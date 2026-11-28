import fs from 'node:fs'
import { expect, test } from 'vitest'
import { prisma } from './db.server.ts'
import { openMtgCardDb } from './mtg-card-db.server.ts'

/**
 * The Scryfall writer opens its own connection next to Prisma's. If it used a
 * different copy of SQLite (node:sqlite did), closing it looked like closing
 * the last connection: SQLite deleted the write-ahead log while Prisma was
 * still writing to it, and every later edit was lost when the app stopped.
 */
test("closing the Scryfall writer leaves Prisma's write-ahead log alone", async () => {
	const databasePath = process.env.DATABASE_URL!.replace(/^file:/, '')
	await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL')
	await prisma.mtgSync.create({ data: { status: 'success' } })
	expect(fs.existsSync(`${databasePath}-wal`)).toBe(true)

	const db = openMtgCardDb()
	expect(db.printingIdsNotIn(new Set())).toEqual([])
	db.close()

	// Prisma is still connected, so the log must still be there
	expect(fs.existsSync(`${databasePath}-wal`)).toBe(true)
	await prisma.mtgSync.create({ data: { status: 'success' } })
	expect(await prisma.mtgSync.count()).toBe(2)
})

test('nothing else opens the app database with node:sqlite', async () => {
	// node:sqlite is fine for other files (the cache database), never for
	// data.db: see app/utils/mtg-card-db.server.ts
	const allowed = new Set(['app/utils/cache.server.ts'])
	const sources = fs
		.globSync('{app,server,other}/**/*.{ts,tsx}')
		.filter((file) => !file.includes('.test.'))
	const offenders = sources.filter(
		(file) =>
			!allowed.has(file) &&
			/from ['"]node:sqlite['"]/.test(fs.readFileSync(file, 'utf8')),
	)
	expect(offenders).toEqual([])
})
