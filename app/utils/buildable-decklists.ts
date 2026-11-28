/**
 * The Buildable decks page's filter choices, shared by its loader and its
 * form. Kept out of buildable-decklists.server.ts: the page's browser code
 * can't import a .server module.
 */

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
