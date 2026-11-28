import { cachedUntilNextSync } from './card-data-cache.server.ts'
import { getOwnedCounts } from './collection.server.ts'
import { prisma } from './db.server.ts'
import { DECK_FORMATS, type DeckFormat } from './deck-formats.ts'
import { getFormatRules, toCardLite } from './deck-rules.server.ts'
import { formatIssue, isIdentity, toBanList } from './deck-rules.ts'
import { type DeckSide } from './deck.ts'

export const BUILDABLE_PER_PAGE = 24

export const BUILDABLE_SORTS = ['missing', 'newest'] as const
export type BuildableSort = (typeof BUILDABLE_SORTS)[number]

/** "Published within" choices, in days. */
export const BUILDABLE_SINCE = {
	'1m': 31,
	'6m': 183,
	'1y': 366,
	'2y': 731,
} as const
export type BuildableSince = keyof typeof BUILDABLE_SINCE

export type BuildableFilters = {
	side?: DeckSide
	factionId?: string
	formatId?: DeckFormat
	since?: BuildableSince
	/** at least this many of the deck's cards (identity aside) owned */
	minOwned?: number
	/** at most this many of the deck's cards missing */
	maxMissing?: number
	/** only decks whose identity is owned */
	ownIdentity?: boolean
	/** words in the deck's name, author or identity */
	q?: string
	sort?: BuildableSort
	page?: number
	/** for tests: "now", for `since` */
	now?: number
}

type CardInfo = { id: string; title: string; factionId: string }

type IndexedDecklist = {
	id: string
	name: string
	author: string
	identity: number
	sideId: string
	factionId: string
	createdAt: number
	/** the deck's cards (identity aside), as indexes into `cards` */
	cardIdx: Uint16Array
	counts: Uint8Array
	/** copies in the deck, identity aside */
	total: number
	/** bit i set: legal in DECK_FORMATS[i] (card pool and ban list) */
	legal: number
	/** lowercased name, author and identity title, for `q` */
	search: string
}

type DecklistIndex = {
	cards: Array<CardInfo>
	cardIdxById: Map<string, number>
	decklists: Array<IndexedDecklist>
}

function lower(text: string) {
	return text
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
}

/**
 * Every mirrored decklist in a compact form (card ids interned to small
 * integers), with its format legality worked out once. ~76k decklists fit
 * in a few tens of MB, and the index only changes when a sync runs.
 */
function getDecklistIndex() {
	return cachedUntilNextSync('buildable-decklists:index', buildDecklistIndex)
}

async function buildDecklistIndex(): Promise<DecklistIndex> {
	const [cardRows, decklistRows, banLists] = await Promise.all([
		prisma.card.findMany({
			select: {
				id: true,
				title: true,
				sideId: true,
				factionId: true,
				typeId: true,
				subtypes: true,
				deckLimit: true,
				influenceCost: true,
				agendaPoints: true,
				minimumDeckSize: true,
				influenceLimit: true,
				legalFormats: true,
			},
		}),
		prisma.nrdbDecklist.findMany({
			select: {
				id: true,
				name: true,
				author: true,
				identityCardId: true,
				sideId: true,
				factionId: true,
				cardSlots: true,
				createdAt: true,
			},
		}),
		Promise.all(
			DECK_FORMATS.map(async (f) => toBanList(await getFormatRules(f))),
		),
	])

	const cards: Array<CardInfo> = []
	const cardIdxById = new Map<string, number>()
	const legalMask: Array<number> = []
	const identityCards = new Set<string>()
	for (const row of cardRows) {
		const card = toCardLite(row)
		cardIdxById.set(card.id, cards.length)
		cards.push({ id: card.id, title: card.title, factionId: card.factionId })
		let mask = 0
		DECK_FORMATS.forEach((f, i) => {
			if (!formatIssue(card, f, banLists[i] ?? null)) mask |= 1 << i
		})
		legalMask.push(mask)
		if (isIdentity(card)) identityCards.add(card.id)
	}
	const allFormats = (1 << DECK_FORMATS.length) - 1
	/** A card NRDB's decklist names that we haven't synced: legal nowhere. */
	function indexOf(cardId: string) {
		let idx = cardIdxById.get(cardId)
		if (idx === undefined) {
			idx = cards.length
			cardIdxById.set(cardId, idx)
			// "some_new_card" → "some new card", until the card sync has it
			cards.push({
				id: cardId,
				title: cardId.replaceAll('_', ' '),
				factionId: 'neutral',
			})
			legalMask.push(0)
		}
		return idx
	}

	const decklists: Array<IndexedDecklist> = []
	for (const row of decklistRows) {
		let slots: Record<string, unknown>
		try {
			slots = JSON.parse(row.cardSlots) as Record<string, unknown>
		} catch {
			continue
		}
		const identity = indexOf(row.identityCardId)
		let legal = legalMask[identity] ?? 0
		const cardIdx: Array<number> = []
		const counts: Array<number> = []
		let total = 0
		for (const [cardId, value] of Object.entries(slots)) {
			const count = typeof value === 'number' ? Math.floor(value) : 0
			if (count <= 0) continue
			if (cardId === row.identityCardId || identityCards.has(cardId)) continue
			const idx = indexOf(cardId)
			cardIdx.push(idx)
			counts.push(Math.min(count, 255))
			total += count
			legal &= legalMask[idx] ?? 0
		}
		decklists.push({
			id: row.id,
			name: row.name,
			author: row.author,
			identity,
			sideId: row.sideId,
			factionId: row.factionId,
			createdAt: row.createdAt.getTime(),
			cardIdx: Uint16Array.from(cardIdx),
			counts: Uint8Array.from(counts),
			total,
			legal: legal & allFormats,
			search: lower(
				`${row.name} ${row.author} ${cards[identity]?.title ?? ''}`,
			),
		})
	}
	return { cards, cardIdxById, decklists }
}

/**
 * NetrunnerDB's published decklists scored against a user's collection:
 * how many of each deck's cards they own (any printing or custom version,
 * up to the copies the deck needs), and what's missing. Copies already in
 * the user's other decks still count as owned.
 */
export async function findBuildableDecklists(
	userId: string,
	filters: BuildableFilters = {},
) {
	const [index, owned] = await Promise.all([
		getDecklistIndex(),
		getOwnedCounts(userId),
	])
	const ownedByIdx = new Uint16Array(index.cards.length)
	for (const [cardId, quantity] of owned.byCard) {
		const idx = index.cardIdxById.get(cardId)
		if (idx !== undefined) ownedByIdx[idx] = Math.min(quantity, 65_535)
	}

	const formatBit =
		filters.formatId !== undefined
			? 1 << DECK_FORMATS.indexOf(filters.formatId)
			: 0
	const since = filters.since
		? (filters.now ?? Date.now()) - BUILDABLE_SINCE[filters.since] * 86_400_000
		: null
	const words = filters.q ? lower(filters.q).split(/\s+/).filter(Boolean) : []

	const matches: Array<{ deck: IndexedDecklist; have: number }> = []
	for (const deck of index.decklists) {
		if (filters.side && deck.sideId !== filters.side) continue
		if (filters.factionId && deck.factionId !== filters.factionId) continue
		if (formatBit && !(deck.legal & formatBit)) continue
		if (since !== null && deck.createdAt < since) continue
		if (filters.ownIdentity && !ownedByIdx[deck.identity]) continue
		if (words.length && !words.every((w) => deck.search.includes(w))) continue
		let have = 0
		for (let i = 0; i < deck.cardIdx.length; i++) {
			have += Math.min(deck.counts[i]!, ownedByIdx[deck.cardIdx[i]!]!)
		}
		if (filters.minOwned !== undefined && have < filters.minOwned) continue
		if (
			filters.maxMissing !== undefined &&
			deck.total - have > filters.maxMissing
		) {
			continue
		}
		matches.push({ deck, have })
	}

	if (filters.sort === 'newest') {
		matches.sort((a, b) => b.deck.createdAt - a.deck.createdAt)
	} else {
		matches.sort(
			(a, b) =>
				a.deck.total - a.have - (b.deck.total - b.have) ||
				b.have - a.have ||
				b.deck.createdAt - a.deck.createdAt,
		)
	}

	const total = matches.length
	const pageCount = Math.max(1, Math.ceil(total / BUILDABLE_PER_PAGE))
	const page = Math.min(Math.max(1, filters.page ?? 1), pageCount)
	const decks = matches
		.slice((page - 1) * BUILDABLE_PER_PAGE, page * BUILDABLE_PER_PAGE)
		.map(({ deck, have }) => {
			const identity = index.cards[deck.identity]!
			const missing: Array<{ cardId: string; title: string; missing: number }> =
				[]
			for (let i = 0; i < deck.cardIdx.length; i++) {
				const idx = deck.cardIdx[i]!
				const short = deck.counts[i]! - ownedByIdx[idx]!
				if (short > 0) {
					const card = index.cards[idx]!
					missing.push({ cardId: card.id, title: card.title, missing: short })
				}
			}
			missing.sort(
				(a, b) => b.missing - a.missing || a.title.localeCompare(b.title),
			)
			return {
				id: deck.id,
				name: deck.name,
				author: deck.author,
				createdAt: new Date(deck.createdAt).toISOString(),
				nrdbUrl: `https://netrunnerdb.com/en/decklist/${deck.id}`,
				sideId: deck.sideId,
				factionId: deck.factionId,
				identity: {
					id: identity.id,
					title: identity.title,
					factionId: identity.factionId,
					owned: ownedByIdx[deck.identity]! > 0,
				},
				totalCards: deck.total,
				ownedCards: have,
				missingCards: deck.total - have,
				missing,
				legalFormats: DECK_FORMATS.filter((_, i) => deck.legal & (1 << i)),
			}
		})

	// art for the page's identities: their newest printing with an image
	const identityIds = [...new Set(decks.map((d) => d.identity.id))]
	const printings = identityIds.length
		? await prisma.printing.findMany({
				where: { cardId: { in: identityIds }, imageSmall: { not: null } },
				orderBy: { dateRelease: 'desc' },
				select: { cardId: true, imageSmall: true },
			})
		: []
	const imageByCard = new Map<string, string>()
	for (const { cardId, imageSmall } of printings) {
		if (imageSmall && !imageByCard.has(cardId)) {
			imageByCard.set(cardId, imageSmall)
		}
	}

	return {
		decks: decks.map((deck) => ({
			...deck,
			identity: {
				...deck.identity,
				imageSmall: imageByCard.get(deck.identity.id) ?? null,
			},
		})),
		total,
		page,
		pageCount,
		/** every mirrored decklist, to tell "none match" from "none synced" */
		decklistCount: index.decklists.length,
	}
}
