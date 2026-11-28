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
export function decklistsPageUrl(since: Date | null, pageSize = PAGE_SIZE) {
	const params = new URLSearchParams({
		'fields[decklists]': FIELDS,
		sort: 'created_at',
		'page[size]': String(pageSize),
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
 * a single request. Returns how many decklists were new.
 *
 * Each page asks for decklists at or after the last one on the page before,
 * rather than following page numbers: a decklist deleted mid-walk would
 * shift every later one back a place and the first of the next page would
 * be skipped for good. "At or after" re-fetches the last few, so decklists
 * published in the same second aren't skipped; upserts make that harmless.
 */
export async function syncNrdbDecklists({
	headers,
	log = () => {},
	pageSize = PAGE_SIZE,
}: {
	headers: Record<string, string>
	log?: (message: string) => void
	/** for tests */
	pageSize?: number
}) {
	const newest = await prisma.nrdbDecklist.findFirst({
		orderBy: { createdAt: 'desc' },
		select: { createdAt: true },
	})
	let since = newest?.createdAt ?? null
	log(
		since
			? `Fetching decklists published since ${since.toISOString()}...`
			: 'Fetching every published decklist (first run, takes several minutes)...',
	)
	let added = 0
	let fetched = 0
	for (;;) {
		const url = decklistsPageUrl(since, pageSize)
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
		let known = 0
		for (let i = 0; i < rows.length; i += WRITE_BATCH_SIZE) {
			const batch = rows.slice(i, i + WRITE_BATCH_SIZE)
			// in batches: SQLite caps the parameters in one query
			known += await prisma.nrdbDecklist.count({
				where: { id: { in: batch.map((r) => r.id) } },
			})
			await prisma.$transaction(
				batch.map(({ id, ...data }) =>
					prisma.nrdbDecklist.upsert({
						where: { id },
						create: { id, ...data },
						update: data,
					}),
				),
			)
		}
		added += rows.length - known
		fetched += rows.length
		if (fetched % 10_000 < pageSize && fetched >= 10_000) {
			log(`  ${fetched} decklists...`)
		}
		const last = rows.at(-1)?.createdAt
		if (rows.length < pageSize || !last) break
		// a whole page published in one second can't move the cursor on
		if (since && last.getTime() <= since.getTime()) {
			throw new Error(
				`NRDB returned ${pageSize} decklists published at ${last.toISOString()}; can't page past them`,
			)
		}
		since = last
	}
	return added
}
