import { expect, test, vi } from 'vitest'
import { prisma } from './db.server.ts'
import { syncNrdbDecklists } from './nrdb-decklists.server.ts'

function decklist(id: string, createdAt: string) {
	return {
		id,
		type: 'decklists',
		attributes: {
			user_id: 'someone',
			name: `Deck ${id}`,
			identity_card_id: 'the_catalyst',
			side_id: 'runner',
			faction_id: 'anarch',
			card_slots: { the_catalyst: 1, corroder: 3 },
			num_cards: 3,
			influence_spent: 0,
			follows_basic_deckbuilding_rules: true,
			created_at: createdAt,
			updated_at: createdAt,
		},
	}
}

type Decklist = ReturnType<typeof decklist>

/**
 * NRDB's decklists oldest first, filtered by `filter[created_at][gte]` and
 * cut to `page[size]`. `failOnRequest` answers that request (counting from
 * 1) with an error, like a sync cut short.
 */
function mockDecklists(
	all: Array<Decklist>,
	{ failOnRequest }: { failOnRequest?: number } = {},
) {
	let requests = 0
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		requests++
		if (requests === failOnRequest) return new Response('down', { status: 503 })
		const url = new URL(input as string)
		const since = url.searchParams.get('filter[created_at][gte]')
		const size = Number(url.searchParams.get('page[size]'))
		const data = all
			.filter(
				(d) => !since || new Date(d.attributes.created_at) >= new Date(since),
			)
			.slice(0, size)
		return Response.json({ data, links: { next: null } })
	})
}

const storedIds = async () =>
	(await prisma.nrdbDecklist.findMany({ orderBy: { id: 'asc' } })).map(
		(d) => d.id,
	)

const sync = () => syncNrdbDecklists({ headers: {}, pageSize: 2 })
const gte = (spy: ReturnType<typeof mockDecklists>, call: number) =>
	new URL(spy.mock.calls[call]![0] as string).searchParams.get(
		'filter[created_at][gte]',
	)

test('picks up where a sync cut short stopped, then fetches only newer decklists', async () => {
	const decklists = [
		decklist('a', '2026-01-01T00:00:00Z'),
		decklist('b', '2026-01-02T00:00:00Z'),
		decklist('c', '2026-01-03T00:00:00Z'),
		decklist('d', '2026-01-04T00:00:00Z'),
		decklist('e', '2026-01-05T00:00:00Z'),
	]
	// the first sync dies on its second page: a and b are kept
	const first = mockDecklists(decklists, { failOnRequest: 2 })
	await expect(sync()).rejects.toThrow(/503/)
	const url = new URL(first.mock.calls[0]![0] as string)
	expect(url.searchParams.get('sort')).toBe('created_at')
	expect(gte(first, 0)).toBeNull()
	// the next page starts at the last decklist of the one before
	expect(gte(first, 1)).toBe('2026-01-02T00:00:00.000Z')
	// notes are left out
	expect(url.searchParams.get('fields[decklists]')).not.toContain('notes')
	expect(await storedIds()).toEqual(['a', 'b'])
	first.mockRestore()

	// the next one starts at b, the newest we have; c, d and e are new
	const second = mockDecklists(decklists)
	expect(await sync()).toBe(3)
	expect(gte(second, 0)).toBe('2026-01-02T00:00:00.000Z')
	expect(await storedIds()).toEqual(['a', 'b', 'c', 'd', 'e'])
	second.mockRestore()

	// caught up: just the newest is new
	const third = mockDecklists([
		...decklists,
		decklist('f', '2026-02-01T00:00:00Z'),
	])
	expect(await sync()).toBe(1)
	expect(third).toHaveBeenCalledTimes(2)

	const stored = await prisma.nrdbDecklist.findUniqueOrThrow({
		where: { id: 'a' },
	})
	expect(stored).toMatchObject({
		name: 'Deck a',
		author: 'someone',
		identityCardId: 'the_catalyst',
		factionId: 'anarch',
		numCards: 3,
	})
	expect(JSON.parse(stored.cardSlots)).toEqual({ the_catalyst: 1, corroder: 3 })
})

test('a decklist deleted mid-walk does not make the next page skip one', async () => {
	const decklists = [
		decklist('a', '2026-01-01T00:00:00Z'),
		decklist('b', '2026-01-02T00:00:00Z'),
		decklist('c', '2026-01-03T00:00:00Z'),
		decklist('d', '2026-01-04T00:00:00Z'),
	]
	const spy = mockDecklists(decklists)
	// "a" is deleted on NRDB right after the first page
	spy.mockImplementationOnce(async () => {
		decklists.shift()
		return Response.json({
			data: [decklist('a', '2026-01-01T00:00:00Z'), decklists[0]],
			links: { next: null },
		})
	})
	await sync()
	expect(await storedIds()).toEqual(['a', 'b', 'c', 'd'])
})
