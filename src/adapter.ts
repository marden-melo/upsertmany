import { AsyncLocalStorage } from 'node:async_hooks'
import { UpsertManyError } from './errors.ts'
import { insertsInto, toUpsert, type Target } from './sql.ts'

/** What this package needs to know of a Prisma driver adapter. */
interface Query {
  sql: string
}
interface Connection {
  executeRaw(query: Query): Promise<number>
  queryRaw(query: Query): Promise<{ rows: unknown[][] }>
}

/** A call to upsertMany, seen from the connection. */
export class Job {
  /** The connection with the transaction of this call. No other one may write for it. */
  connection: Connection | undefined
  /** The id of the interactive transaction that this call is a part of, if it is not its own. */
  transaction: string | undefined
  /** The statement that opens the savepoint, inside a transaction that is not ours. */
  opening: string | undefined
  model: string | undefined
  /** The table that the current rows go to. */
  table: string | undefined
  /** The last arguments of the current `createMany`, after every extension of the client. */
  request: { args?: unknown } | undefined
  /** What the statement for these arguments has to be. */
  targetOf: ((args: unknown) => Target) | undefined
  created = 0
  updated = 0
  /** Keys as the database sees them. */
  keys = new Set<string>()
  /** Our own error, which Prisma would wrap in one of its own. */
  failure: UpsertManyError | undefined
}

export const currentJob = new AsyncLocalStorage<Job>()

const wrapped = new WeakSet<object>()

export function isWrapped(adapter: unknown): boolean {
  return typeof adapter === 'object' && adapter !== null && wrapped.has(adapter)
}

/**
 * Prepares a driver adapter of Prisma for `upsertMany`. Everything else that goes through the
 * adapter stays as it is.
 *
 * ```ts
 * const adapter = withUpsertMany(new PrismaPg({ connectionString }))
 * ```
 */
export function withUpsertMany<A extends { provider: string; connect(): Promise<unknown> }>(
  adapter: A,
): A {
  if (adapter?.provider !== 'postgres' || typeof adapter.connect !== 'function') {
    throw new UpsertManyError(
      'SETUP',
      'withUpsertMany needs a PostgreSQL driver adapter of Prisma 7, such as PrismaPg from @prisma/adapter-pg',
    )
  }
  if (isWrapped(adapter)) return adapter
  const proxy = override(adapter, {
    connect: async (...args: []) => {
      const connection = (await adapter.connect(...args)) as Connection & {
        startTransaction(...args: unknown[]): Promise<Connection>
      }
      return override(connection, {
        ...intercept(connection),
        startTransaction: async (...args: unknown[]) => {
          const job = currentJob.getStore()
          let transaction: Connection
          try {
            transaction = await connection.startTransaction(...args)
          } catch (error) {
            throw (job && noTransactions(error, job)) ?? error
          }
          if (job && !job.opening) job.connection ??= transaction
          return override(transaction, intercept(transaction))
        },
      })
    },
  })
  wrapped.add(proxy)
  return proxy
}

/** The object with some methods replaced. The others still run on the original. */
function override<T extends object>(target: T, methods: Record<string, unknown>): T {
  return new Proxy(target, {
    get(_, name) {
      if (typeof name === 'string' && Object.hasOwn(methods, name)) return methods[name]
      const value: unknown = Reflect.get(target, name)
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}

function intercept(connection: Connection) {
  return {
    executeRaw: async (query: Query): Promise<number> => {
      const job = currentJob.getStore()
      if (!job) return connection.executeRaw(query)
      // Not equal, because Prisma can add a comment at the end.
      if (job.opening && query.sql.startsWith(job.opening)) job.connection = connection
      if (!job.table || !insertsInto(query.sql, job.table)) {
        return connection.executeRaw(query)
      }
      return upsert(connection, query, job)
    },
    queryRaw: async (query: Query) => {
      const job = currentJob.getStore()
      if (job?.table && insertsInto(query.sql, job.table)) throw unknownStatement(job)
      return connection.queryRaw(query)
    },
  }
}

async function upsert(connection: Connection, query: Query, job: Job): Promise<number> {
  if (job.failure) throw job.failure
  if (connection !== job.connection) {
    throw fail(
      job,
      'UNEXPECTED',
      'Prisma sent the rows outside of the transaction of upsertMany, so nothing was written. ' +
        'This happens when an extension runs each query in a transaction of its own',
    )
  }
  if (!job.request || !job.targetOf) throw unknownStatement(job)
  let target: Target
  try {
    target = job.targetOf(job.request.args)
  } catch (error) {
    if (error instanceof UpsertManyError) job.failure = error
    throw error
  }
  const sql = toUpsert(query.sql, target)
  if (sql === undefined) throw unknownStatement(job)

  let rows: unknown[][]
  try {
    rows = (await connection.queryRaw({ ...query, sql })).rows
  } catch (error) {
    throw explain(error, job, target) ?? error
  }
  for (const [created, ...key] of rows) {
    if (created === true || created === 't') job.created++
    else if (created === false || created === 'f') job.updated++
    else throw fail(job, 'UNEXPECTED', 'The database gave an answer that upsertMany does not know')
    const text = JSON.stringify(key)
    if (job.keys.has(text)) throw sameKey(job)
    job.keys.add(text)
  }
  return rows.length
}

function fail(
  job: Job,
  code: UpsertManyError['code'],
  message: string,
  cause?: unknown,
): UpsertManyError {
  return (job.failure ??= new UpsertManyError(code, message, { cause }))
}

function unknownStatement(job: Job): UpsertManyError {
  return fail(
    job,
    'UNEXPECTED',
    'There was a statement for this table that upsertMany does not know, so nothing was written. ' +
      'It can come from an extension that writes to the same table during the call. If you have ' +
      'none, please report it at https://github.com/marden-melo/upsertmany/issues with your ' +
      'version of Prisma',
  )
}

function sameKey(job: Job, cause?: unknown): UpsertManyError {
  return fail(
    job,
    'DUPLICATE_KEY',
    'To the database, two of the rows have the same key, even if they are written in different ' +
      'ways, such as with upper and lower case in a citext column',
    cause,
  )
}

/**
 * Adapters over HTTP have no transactions, and only say so when one starts: until then, they look
 * the same as the others. An error of the connection is not this one.
 */
function noTransactions(error: unknown, job: Job): UpsertManyError | undefined {
  if (!(error instanceof Error && /\btransactions are not supported\b/i.test(error.message))) {
    return undefined
  }
  return fail(
    job,
    'SETUP',
    'upsertMany needs a transaction, and this driver adapter has none, as the ones that work over ' +
      'HTTP. With @prisma/adapter-neon, use PrismaNeon, and not PrismaNeonHttp',
    error,
  )
}

interface DatabaseError {
  code?: unknown
  message?: unknown
  originalCode?: unknown
  originalMessage?: unknown
}

/**
 * The errors of PostgreSQL that have a clear reason here. A trigger can fail with the same codes,
 * so the message counts too: PostgreSQL translates it, but not the names of SQL in it.
 */
function explain(error: unknown, job: Job, target: Target): UpsertManyError | undefined {
  const cause = (error as { cause?: DatabaseError } | null)?.cause
  const code = cause?.originalCode ?? cause?.code
  const message = String(cause?.originalMessage ?? cause?.message)
  const aboutConflict = message.includes('ON CONFLICT')
  if (code === '21000' && aboutConflict) return sameKey(job, error)
  if (code === '42P10' && aboutConflict) {
    return fail(
      job,
      'NO_UNIQUE_INDEX',
      `The table "${target.table}" has no unique index on exactly ${target.key.join(' + ')}. ` +
        'It is in the Prisma schema, so a migration may be missing in this database',
      error,
    )
  }
  // In a table with partitions, there is no xmax to read, and the message does not say why.
  if (code === '0A000' && (aboutConflict || message.includes('system column'))) {
    return fail(
      job,
      'UNSUPPORTED_TABLE',
      `upsertMany does not work with the table "${target.table}". Tables with partitions or rules are not supported`,
      error,
    )
  }
  return undefined
}
