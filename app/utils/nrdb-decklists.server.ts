import { prisma } from './db.server.ts'

const DECKLISTS_URL = 'https://api.netrunnerdb.com/api/v3/public/decklists'
const PAGE_SIZE = 1000
const FETCH_TIMEOUT_MS = 60_000
const WRITE_BATCH_SIZE = 200
// Notes are long HTML we never show; leaving them out halves each page.
const FIELDS = [
	'user_id',
	'name',
	'identity_card_id',
	'side_id',
	'faction_id',
	'card_slots',
	'num_cards',
	'influence_spent',
	'follows_basic_deckbuilding_rules',
	'created_at',
	'updated_at',
].join(',')

type NrdbDecklist = {
	user_id: string
	name: string
	identity_card_id: string
	side_id: string
	faction_id: string
	card_slots: Record<string, number> | null
	num_cards: number | null
	influence_spent: number | null
	follows_basic_deckbuilding_rules: boolean | null
	created_at: string
	updated_at: string | null
}

type DecklistPage = {
	data: Array<{ id: string; attributes: NrdbDecklist }>
	links?: { next?: string | null }
}

/** Decklists published at or after `since` (all of them without), oldest first. */
export function decklistsPageUrl(since: Date | null) {
	const params = new URLSearchParams({
		'fields[decklists]': FIELDS,
		sort: 'created_at',
		'page[size]': String(PAGE_SIZE),
	})
	if (since) params.set('filter[created_at][gte]', since.toISOString())
	return `${DECKLISTS_URL}?${params}`
}

function toRow({ id, attributes: a }: DecklistPage['data'][number]) {
	return {
		id,
		name: a.name || 'Untitled',
		author: a.user_id,
		identityCardId: a.identity_card_id,
		sideId: a.side_id,
		factionId: a.faction_id,
		cardSlots: JSON.stringify(a.card_slots ?? {}),
		numCards: a.num_cards ?? 0,
		influenceSpent: a.influence_spent,
		followsBasicRules: a.follows_basic_deckbuilding_rules ?? true,
		createdAt: new Date(a.created_at),
		updatedAt: new Date(a.updated_at ?? a.created_at),
	}
}

/**
 * Mirror NetrunnerDB's published decklists, oldest first, starting from the
 * newest one we already have (published decklists don't change their
 * cards). Each page is written as it arrives, so a sync cut short — the app
 * quit during the first one, which fetches ~76k decklists and takes several
 * minutes — picks up where it stopped next time. Once caught up, a sync is
 * a single request. Returns how many decklists were written.
 */
export async function syncNrdbDecklists({
	headers,
	log = () => {},
}: {
	headers: Record<string, string>
	log?: (message: string) => void
}) {
	const newest = await prisma.nrdbDecklist.findFirst({
		orderBy: { createdAt: 'desc' },
		select: { createdAt: true },
	})
	const since = newest?.createdAt ?? null
	log(
		since
			? `Fetching decklists published since ${since.toISOString()}...`
			: 'Fetching every published decklist (first run, takes several minutes)...',
	)
	// "at or after" re-fetches the newest few we have, so decklists
	// published in the same second as it aren't skipped; upserts make that
	// harmless
	let url: string | null | undefined = decklistsPageUrl(since)
	let written = 0
	while (url) {
		const response = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		})
		if (!response.ok) {
			throw new Error(
				`NRDB request failed (${response.status} ${response.statusText}): ${url}`,
			)
		}
		const page = (await response.json()) as DecklistPage
		const rows = page.data.map(toRow)
		for (let i = 0; i < rows.length; i += WRITE_BATCH_SIZE) {
			await prisma.$transaction(
				rows.slice(i, i + WRITE_BATCH_SIZE).map(({ id, ...data }) =>
					prisma.nrdbDecklist.upsert({
						where: { id },
						create: { id, ...data },
						update: data,
					}),
				),
			)
		}
		written += rows.length
		if (written % 10_000 < PAGE_SIZE && written >= 10_000) {
			log(`  ${written} decklists...`)
		}
		url = rows.length ? page.links?.next : null
	}
	return written
}
