// The parts of better-sqlite3 the app uses directly (it ships no types, and
// Prisma's adapter, which also uses it, doesn't export them). Kept small on
// purpose: add to it as code needs more.
declare module 'better-sqlite3' {
	namespace Database {
		type Value = string | number | bigint | Buffer | null

		interface RunResult {
			changes: number
			lastInsertRowid: number | bigint
		}

		interface Statement {
			run(...params: Array<Value>): RunResult
			get(...params: Array<Value>): unknown
			all(...params: Array<Value>): Array<unknown>
		}

		interface Options {
			readonly?: boolean
			fileMustExist?: boolean
			timeout?: number
		}

		interface Database {
			prepare(sql: string): Statement
			exec(sql: string): this
			close(): this
			readonly open: boolean
		}
	}

	const Database: {
		new (filename: string, options?: Database.Options): Database.Database
	}

	export default Database
}
