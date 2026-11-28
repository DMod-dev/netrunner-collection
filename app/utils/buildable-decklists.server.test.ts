import { expect, test } from 'vitest'
import { createUser } from '#tests/db-utils.ts'
import { insertCards } from '#tests/deck-db.ts'
import { findBuildableDecklists } from './buildable-decklists.server.ts'
import { prisma } from './db.server.ts'

// insertCards' printings: 30000 precision_design, 30001 hedge_fund,
// 30002 the_catalyst, 30003 corroder
async function setup() {
	await insertCards()
	const user = await prisma.user.create({
		data: createUser(),
		select: { id: true },
	})
	await prisma.collectionEntry.createMany({
		data: [
			{ userId: user.id, printingId: '30002', quantity: 1 },
			{ userId: user.id, printingId: '30003', quantity: 2 },
		],
	})
	const decklist = (
		id: string,
		identityCardId: string,
		cardSlots: Record<string, number>,
		createdAt: string,
	) => ({
		id,
		name: `Deck ${id}`,
		author: 'nrdb_player',
		identityCardId,
		sideId: identityCardId === 'precision_design' ? 'corp' : 'runner',
		factionId:
			identityCardId === 'precision_design' ? 'haas_bioroid' : 'anarch',
		cardSlots: JSON.stringify({ [identityCardId]: 1, ...cardSlots }),
		numCards: Object.values(cardSlots).reduce((a, b) => a + b, 0),
		createdAt: new Date(createdAt),
		updatedAt: new Date(createdAt),
	})
	await prisma.nrdbDecklist.createMany({
		data: [
			decklist('runner', 'the_catalyst', { corroder: 3 }, '2026-11-01'),
			decklist('corp', 'precision_design', { hedge_fund: 3 }, '2025-01-01'),
			// a card we haven't synced: never owned, and legal nowhere
			decklist(
				'future',
				'the_catalyst',
				{ corroder: 3, future_card: 2 },
				'2026-11-20',
			),
		],
	})
	return user.id
}

const ids = (result: Awaited<ReturnType<typeof findBuildableDecklists>>) =>
	result.decks.map((d) => d.id)

test('scores every decklist against the collection, fewest missing first', async () => {
	const userId = await setup()
	const result = await findBuildableDecklists(userId)
	expect(result.decklistCount).toBe(3)
	expect(result.total).toBe(3)
	// "future" and "corp" both miss 3; "future" owns more
	expect(ids(result)).toEqual(['runner', 'future', 'corp'])
	expect(result.decks[0]).toMatchObject({
		name: 'Deck runner',
		author: 'nrdb_player',
		nrdbUrl: 'https://netrunnerdb.com/en/decklist/runner',
		// the identity isn't one of the deck's cards
		totalCards: 3,
		ownedCards: 2,
		missingCards: 1,
		missing: [{ cardId: 'corroder', title: 'Corroder', missing: 1 }],
		legalFormats: ['standard'],
		identity: {
			id: 'the_catalyst',
			title: 'The Catalyst: Convention Breaker',
			owned: true,
			imageSmall: 'https://img/the_catalyst.jpg',
		},
	})
	expect(result.decks[1]).toMatchObject({
		missing: [
			{ cardId: 'future_card', missing: 2 },
			{ cardId: 'corroder', missing: 1 },
		],
		legalFormats: [],
	})
	expect(result.decks[2]?.identity.owned).toBe(false)
})

test('filters by cards owned, missing, side, faction, format, date and words', async () => {
	const userId = await setup()
	const find = async (filters: Parameters<typeof findBuildableDecklists>[1]) =>
		ids(await findBuildableDecklists(userId, filters))

	expect(await find({ minOwned: 2 })).toEqual(['runner', 'future'])
	expect(await find({ maxMissing: 1 })).toEqual(['runner'])
	expect(await find({ side: 'corp' })).toEqual(['corp'])
	expect(await find({ factionId: 'anarch' })).toEqual(['runner', 'future'])
	expect(await find({ formatId: 'standard' })).toEqual(['runner', 'corp'])
	expect(await find({ ownIdentity: true })).toEqual(['runner', 'future'])
	expect(
		await find({ since: '1m', now: new Date('2026-11-28').getTime() }),
	).toEqual(['runner', 'future'])
	expect(await find({ q: 'precision' })).toEqual(['corp'])
	expect(await find({ q: 'NRDB_player deck future' })).toEqual(['future'])
	expect(await find({ sort: 'newest' })).toEqual(['future', 'runner', 'corp'])
})
