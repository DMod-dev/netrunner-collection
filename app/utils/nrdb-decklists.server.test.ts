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
 * NRDB's decklists oldest first, `perPage` to a page, linked by `next`, and
 * filtered by `filter[created_at][gte]`. `failOnPage` answers that page with
 * an error, like a sync cut short.
 */
function mockDecklists(
	all: Array<Decklist>,
	{ perPage = 2, failOnPage }: { perPage?: number; failOnPage?: number } = {},
) {
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		const url = new URL(input as string)
		const since = url.searchParams.get('filter[created_at][gte]')
		const matching = all.filter(
			(d) => !since || new Date(d.attributes.created_at) >= new Date(since),
		)
		const page = Number(url.searchParams.get('page[number]') ?? '1')
		if (page === failOnPage) return new Response('down', { status: 503 })
		const data = matching.slice((page - 1) * perPage, page * perPage)
		const next = page * perPage < matching.length ? new URL(url) : null
		next?.searchParams.set('page[number]', String(page + 1))
		return Response.json({ data, links: { next: next?.toString() ?? null } })
	})
}

const storedIds = async () =>
	(await prisma.nrdbDecklist.findMany({ orderBy: { id: 'asc' } })).map(
		(d) => d.id,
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
	const first = mockDecklists(decklists, { failOnPage: 2 })
	await expect(syncNrdbDecklists({ headers: {} })).rejects.toThrow(/503/)
	const url = new URL(first.mock.calls[0]![0] as string)
	expect(url.searchParams.get('sort')).toBe('created_at')
	expect(url.searchParams.has('filter[created_at][gte]')).toBe(false)
	// notes are left out
	expect(url.searchParams.get('fields[decklists]')).not.toContain('notes')
	expect(await storedIds()).toEqual(['a', 'b'])
	first.mockRestore()

	// the next one starts at b, the newest we have
	const second = mockDecklists(decklists)
	expect(await syncNrdbDecklists({ headers: {} })).toBe(4)
	expect(
		new URL(second.mock.calls[0]![0] as string).searchParams.get(
			'filter[created_at][gte]',
		),
	).toBe('2026-01-02T00:00:00.000Z')
	expect(await storedIds()).toEqual(['a', 'b', 'c', 'd', 'e'])
	second.mockRestore()

	// caught up: one page with just the newest
	const third = mockDecklists([
		...decklists,
		decklist('f', '2026-02-01T00:00:00Z'),
	])
	expect(await syncNrdbDecklists({ headers: {} })).toBe(2)
	expect(third).toHaveBeenCalledTimes(1)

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
