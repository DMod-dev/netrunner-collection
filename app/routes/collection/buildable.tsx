import { type SEOHandle } from '@nasa-gcn/remix-seo'
import { SearchMd, XClose } from '@untitledui/icons'
import { useId, useState } from 'react'
import {
	Form,
	Link,
	type Location,
	useLocation,
	useNavigation,
	useNavigationType,
	useSearchParams,
	useSubmit,
} from 'react-router'
import { washedOut, washedOutBackdrop } from '#app/components/card-art.tsx'
import {
	FilterSelect,
	Pagination,
} from '#app/components/collection-pages/cards.tsx'
import { CollectionNav } from '#app/components/collection-ui.tsx'
import { GeneralErrorBoundary } from '#app/components/error-boundary.tsx'
import { FactionDot } from '#app/components/printing-tile.tsx'
import { Button, buttonVariants } from '#app/components/ui/button.tsx'
import { Icon } from '#app/components/ui/icon.tsx'
import { Input } from '#app/components/ui/input.tsx'
import { Label } from '#app/components/ui/label.tsx'
import {
	NativeSelect,
	NativeSelectOptGroup,
	NativeSelectOption,
} from '#app/components/ui/native-select.tsx'
import { StatusButton } from '#app/components/ui/status-button.tsx'
import { findBuildableDecklists } from '#app/utils/buildable-decklists.server.ts'
import {
	BUILDABLE_SINCE,
	BUILDABLE_SORTS,
} from '#app/utils/buildable-decklists.ts'
import { requireCollectionAccess } from '#app/utils/collection-access.server.ts'
import { formatDate } from '#app/utils/dates.ts'
import { DECK_FORMAT_NAMES, DECK_FORMATS } from '#app/utils/deck-formats.ts'
import { getIdentityFactions } from '#app/utils/deck.server.ts'
import { DECK_SIDES } from '#app/utils/deck.ts'
import { cn, pageTitle, useDebounce } from '#app/utils/misc.tsx'
import { type Route } from './+types/buildable.ts'

export const handle: SEOHandle = {
	getSitemapEntries: () => null,
}

const SIDE_NAMES = { corp: 'Corp', runner: 'Runner' } as const
const SINCE_NAMES: Record<keyof typeof BUILDABLE_SINCE, string> = {
	'1m': 'Past month',
	'6m': 'Past 6 months',
	'1y': 'Past year',
	'2y': 'Past 2 years',
}
const SORT_NAMES: Record<(typeof BUILDABLE_SORTS)[number], string> = {
	missing: 'Fewest missing',
	newest: 'Newest',
}

/** A whole number ≥ 0 from the URL, or undefined. */
function count(value: string | null) {
	if (value === null || value.trim() === '') return undefined
	const n = Number(value)
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined
}

// Owner-only, like deck check: it reads your own collection.
export async function loader({ request }: Route.LoaderArgs) {
	const { ownerId } = await requireCollectionAccess(request)
	const url = new URL(request.url)
	const get = (key: string) => url.searchParams.get(key) || undefined
	const side = DECK_SIDES.find((s) => s === get('side'))
	const factions = await getIdentityFactions()
	const faction = factions.find((f) => f.id === get('faction'))
	const results = await findBuildableDecklists(ownerId, {
		side,
		factionId:
			faction && (!side || faction.sideId === side) ? faction.id : undefined,
		formatId: DECK_FORMATS.find((f) => f === get('format')),
		since: (
			Object.keys(BUILDABLE_SINCE) as Array<keyof typeof BUILDABLE_SINCE>
		).find((s) => s === get('since')),
		minOwned: count(url.searchParams.get('minOwned')),
		maxMissing: count(url.searchParams.get('maxMissing')),
		ownIdentity: url.searchParams.get('ownIdentity') === 'on',
		q: get('q'),
		sort: BUILDABLE_SORTS.find((s) => s === get('sort')),
		page: Number(get('page')) || 1,
	})
	return { ...results, factions }
}

export const meta: Route.MetaFunction = () => [
	{ title: pageTitle('Buildable decks') },
]

function searchOnly(searchParams: URLSearchParams) {
	const params = new URLSearchParams(searchParams)
	params.delete('page')
	return params.toString()
}

const FROM_SEARCH = 'buildable-search'
function isFromSearch(location: Location) {
	return (location.state as { from?: unknown } | null)?.from === FROM_SEARCH
}

export default function BuildableRoute({ loaderData }: Route.ComponentProps) {
	const { decks, total, page, pageCount, factions, decklistCount } = loaderData
	const [searchParams] = useSearchParams()
	const location = useLocation()
	const navigationType = useNavigationType()

	// Same as /decklists: remount the uncontrolled form when the search
	// changes from outside it (clearing, back/forward), not while typing.
	const search = searchOnly(searchParams)
	const [form, setForm] = useState({ search, key: 0 })
	if (form.search !== search) {
		setForm({
			search,
			key:
				navigationType !== 'POP' && isFromSearch(location)
					? form.key
					: form.key + 1,
		})
	}
	const formatId = DECK_FORMATS.find((f) => f === searchParams.get('format'))

	return (
		<main className="container mb-24 flex flex-col gap-6">
			<CollectionNav />
			<header className="flex flex-col gap-1">
				<h1 className="text-h2">Buildable decks</h1>
				<p className="text-muted-foreground max-w-prose">
					NetrunnerDB’s published decklists, matched against your collection.
					Any printing or version of a card counts; the identity is shown
					separately and isn’t counted in the deck’s cards.
				</p>
			</header>
			<SearchForm key={form.key} factions={factions} />
			{decklistCount === 0 ? (
				<div className="bg-muted/50 flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center">
					<h2 className="font-semibold">No decklists synced yet</h2>
					<p className="text-muted-foreground max-w-prose text-sm">
						NetrunnerDB’s decklists arrive with the card data sync. Run{' '}
						<code>npm run sync:nrdb</code>, or start a sync from the admin page;
						the first one takes several minutes.
					</p>
				</div>
			) : (
				<>
					<p
						role="status"
						className="text-muted-foreground text-sm tabular-nums"
					>
						{total.toLocaleString()} of {decklistCount.toLocaleString()}{' '}
						decklists
					</p>
					{decks.length ? (
						<ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
							{decks.map((deck) => (
								<li key={deck.id} className="min-w-0">
									<DecklistCard deck={deck} formatId={formatId} />
								</li>
							))}
						</ul>
					) : (
						<div className="bg-muted/50 flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-12 text-center">
							<h2 className="font-semibold">No decklists match</h2>
							<p className="text-muted-foreground max-w-prose text-sm">
								Try a lower card count, or clear some filters.
							</p>
						</div>
					)}
					{pageCount > 1 ? (
						<Pagination page={page} pageCount={pageCount} />
					) : null}
				</>
			)}
		</main>
	)
}

type Deck = Route.ComponentProps['loaderData']['decks'][number]

function DecklistCard({
	deck,
	formatId,
}: {
	deck: Deck
	formatId: (typeof DECK_FORMATS)[number] | undefined
}) {
	const { identity } = deck
	const complete = deck.missingCards === 0
	const percent = deck.totalCards
		? Math.round((deck.ownedCards / deck.totalCards) * 100)
		: 100
	return (
		<article className="bg-muted/50 flex h-full gap-3 rounded-lg p-3">
			<div
				className={cn(
					'bg-muted aspect-[5/7] w-20 shrink-0 overflow-hidden rounded-md',
					!identity.owned && washedOutBackdrop,
				)}
			>
				{identity.imageSmall ? (
					<img
						src={identity.imageSmall}
						alt=""
						loading="lazy"
						width={80}
						height={112}
						className={cn(
							'size-full object-cover',
							!identity.owned && washedOut,
						)}
					/>
				) : null}
			</div>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<h2 className="font-bold">
					<a
						href={deck.nrdbUrl}
						target="_blank"
						rel="noreferrer"
						className="line-clamp-2 hover:underline"
					>
						{deck.name}
					</a>
				</h2>
				<p className="text-muted-foreground truncate text-xs">
					by {deck.author} · {formatDate(deck.createdAt)}
				</p>
				<p className="text-muted-foreground truncate text-xs">
					<FactionDot factionId={identity.factionId} /> {identity.title}
				</p>
				<div className="mt-1 flex flex-col gap-1">
					<div className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
						<span>
							<span className="font-semibold">{deck.ownedCards}</span> /{' '}
							{deck.totalCards} cards owned
						</span>
						<span
							className={cn(
								'text-xs font-semibold',
								complete
									? 'text-green-700 dark:text-green-300'
									: 'text-amber-800 dark:text-amber-200',
							)}
						>
							{complete ? 'Have every card' : `${deck.missingCards} missing`}
						</span>
					</div>
					<div
						className="bg-muted h-1.5 overflow-hidden rounded-full"
						role="presentation"
					>
						<div
							className={cn(
								'h-full rounded-full',
								complete ? 'bg-green-600' : 'bg-amber-500',
							)}
							style={{ width: `${percent}%` }}
						/>
					</div>
				</div>
				{deck.missing.length ? (
					<details className="text-sm">
						<summary className="text-muted-foreground hover:text-foreground cursor-pointer text-xs">
							Show missing cards
						</summary>
						<ul className="mt-1 columns-2 gap-4 text-xs">
							{deck.missing.map((card) => (
								<li key={card.cardId} className="break-inside-avoid">
									<span className="tabular-nums">{card.missing}×</span>{' '}
									{card.title}
								</li>
							))}
						</ul>
					</details>
				) : null}
				<div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
					{identity.owned ? null : (
						<span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-900 dark:text-amber-100">
							Identity not owned
						</span>
					)}
					{deck.legalFormats.map((f) => (
						<span
							key={f}
							className="bg-secondary text-secondary-foreground rounded-full px-2 py-0.5 text-xs font-semibold"
						>
							{DECK_FORMAT_NAMES[f]}
						</span>
					))}
					<SaveAsDeckButton
						url={deck.nrdbUrl}
						formatId={
							formatId ??
							deck.legalFormats[0] ??
							('eternal' satisfies (typeof DECK_FORMATS)[number])
						}
					/>
				</div>
			</div>
		</article>
	)
}

/** Import the decklist as one of your decks, filled from the collection. */
function SaveAsDeckButton({
	url,
	formatId,
}: {
	url: string
	formatId: (typeof DECK_FORMATS)[number]
}) {
	const navigation = useNavigation()
	// every card has one of these forms; only the one submitted spins
	const isPending =
		navigation.state !== 'idle' &&
		navigation.formAction === '/decks/new?mode=import' &&
		navigation.formData?.get('deck') === url
	return (
		<Form method="POST" action="/decks/new?mode=import" className="ml-auto">
			<input type="hidden" name="intent" value="import" />
			<input type="hidden" name="deck" value={url} />
			<input type="hidden" name="formatId" value={formatId} />
			<StatusButton
				type="submit"
				variant="outline"
				size="sm"
				status={isPending ? 'pending' : 'idle'}
				disabled={isPending}
			>
				Save as deck
			</StatusButton>
		</Form>
	)
}

function SearchForm({
	factions,
}: {
	factions: Route.ComponentProps['loaderData']['factions']
}) {
	const [searchParams] = useSearchParams()
	const location = useLocation()
	const submit = useSubmit()
	const id = useId()
	const [initialQuery] = useState(() => searchParams.get('q') ?? '')
	const [side, setSide] = useState(() =>
		DECK_SIDES.find((s) => s === searchParams.get('side')),
	)

	const factionOptions = (sideId: string) =>
		factions
			.filter((f) => f.sideId === sideId)
			.map((f) => (
				<NativeSelectOption key={f.id} value={f.id}>
					{f.name}
				</NativeSelectOption>
			))

	function changeSide(form: HTMLFormElement, value: string) {
		const next = DECK_SIDES.find((s) => s === value)
		setSide(next)
		const faction = form.elements.namedItem('faction')
		if (!(faction instanceof HTMLSelectElement) || !next) return
		if (factions.find((f) => f.id === faction.value)?.sideId !== next) {
			faction.value = ''
		}
	}

	function submitSearch(form: HTMLFormElement) {
		const params = new URLSearchParams()
		for (const [key, value] of new FormData(form)) {
			if (typeof value !== 'string' || value === '') continue
			// the default sort stays out of the URL
			if (key === 'sort' && value === BUILDABLE_SORTS[0]) continue
			params.append(key, value)
		}
		if (params.toString() === searchOnly(searchParams)) return
		void submit(params, {
			method: 'GET',
			action: location.pathname,
			replace: true,
			preventScrollReset: true,
			state: { from: FROM_SEARCH },
		})
	}
	const autoSubmit = useDebounce(submitSearch, 400)
	const hasFilters = [...searchParams.keys()].some((key) => key !== 'page')

	return (
		<Form
			method="GET"
			role="search"
			className="bg-muted flex flex-col gap-3 rounded-lg p-3"
			onChange={(e) => {
				const target = e.target
				if (target instanceof HTMLSelectElement && target.name === 'side') {
					changeSide(e.currentTarget, target.value)
				}
				autoSubmit(e.currentTarget)
			}}
			onSubmit={(e) => {
				e.preventDefault()
				autoSubmit.cancel()
				submitSearch(e.currentTarget)
			}}
		>
			<div className="flex gap-2">
				<Label htmlFor={`${id}-q`} className="sr-only">
					Search decklists
				</Label>
				<Input
					id={`${id}-q`}
					type="search"
					name="q"
					placeholder="Deck name, identity or author"
					defaultValue={initialQuery}
					autoComplete="off"
					className="bg-background"
				/>
				<Button type="submit" size="icon" aria-label="Search">
					<Icon icon={SearchMd} size="sm" />
				</Button>
				{hasFilters ? (
					<Link
						to="."
						replace
						preventScrollReset
						aria-label="Clear search"
						className={cn(
							buttonVariants({ variant: 'outline' }),
							'bg-background shrink-0',
						)}
					>
						<Icon icon={XClose} size="sm" />
					</Link>
				) : null}
			</div>
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				<FilterSelect name="side" label="Side" searchParams={searchParams}>
					{DECK_SIDES.map((s) => (
						<NativeSelectOption key={s} value={s}>
							{SIDE_NAMES[s]}
						</NativeSelectOption>
					))}
				</FilterSelect>
				<FilterSelect
					name="faction"
					label="Faction"
					searchParams={searchParams}
				>
					{side
						? factionOptions(side)
						: DECK_SIDES.map((s) => (
								<NativeSelectOptGroup key={s} label={SIDE_NAMES[s]}>
									{factionOptions(s)}
								</NativeSelectOptGroup>
							))}
				</FilterSelect>
				<FilterSelect
					name="format"
					label="Legal in"
					allLabel="Any format"
					searchParams={searchParams}
				>
					{DECK_FORMATS.map((f) => (
						<NativeSelectOption key={f} value={f}>
							{DECK_FORMAT_NAMES[f]}
						</NativeSelectOption>
					))}
				</FilterSelect>
				<FilterSelect
					name="since"
					label="Published"
					allLabel="Any time"
					searchParams={searchParams}
				>
					{Object.entries(SINCE_NAMES).map(([value, name]) => (
						<NativeSelectOption key={value} value={value}>
							{name}
						</NativeSelectOption>
					))}
				</FilterSelect>
				<NumberField
					name="minOwned"
					label="Own at least (cards)"
					placeholder="e.g. 40"
					searchParams={searchParams}
				/>
				<NumberField
					name="maxMissing"
					label="Missing at most (cards)"
					placeholder="e.g. 5"
					searchParams={searchParams}
				/>
				<div className="flex flex-col gap-1">
					<Label
						htmlFor={`${id}-sort`}
						className="text-muted-foreground text-xs"
					>
						Sort
					</Label>
					<NativeSelect
						id={`${id}-sort`}
						name="sort"
						defaultValue={searchParams.get('sort') ?? BUILDABLE_SORTS[0]}
						className="w-full"
					>
						{BUILDABLE_SORTS.map((s) => (
							<NativeSelectOption key={s} value={s}>
								{SORT_NAMES[s]}
							</NativeSelectOption>
						))}
					</NativeSelect>
				</div>
				<label className="flex items-center gap-2 self-end pb-2 text-sm">
					<input
						type="checkbox"
						name="ownIdentity"
						defaultChecked={searchParams.get('ownIdentity') === 'on'}
						className="size-4"
					/>
					I own the identity
				</label>
			</div>
		</Form>
	)
}

function NumberField({
	name,
	label,
	placeholder,
	searchParams,
}: {
	name: string
	label: string
	placeholder: string
	searchParams: URLSearchParams
}) {
	const id = useId()
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className="text-muted-foreground text-xs">
				{label}
			</Label>
			<Input
				id={id}
				type="number"
				name={name}
				min={0}
				max={99}
				inputMode="numeric"
				placeholder={placeholder}
				defaultValue={searchParams.get(name) ?? ''}
				className="bg-background"
			/>
		</div>
	)
}

export function ErrorBoundary() {
	return <GeneralErrorBoundary />
}
