import { currentJob, isWrapped, Job } from './adapter.ts'
import { UpsertManyError } from './errors.ts'
import { prepareRows, type Group, type Row } from './rows.ts'
import { modelsOf, type Model } from './schema.ts'
import type { Target } from './sql.ts'
import type { UpsertManyKey, UpsertManyOptions, UpsertManyResult } from './types.ts'

export { withUpsertMany } from './adapter.ts'
export { UpsertManyError, type UpsertManyErrorCode } from './errors.ts'
export type { UpsertManyKey, UpsertManyOptions, UpsertManyResult, UpsertManyRow } from './types.ts'

/** What one statement can take. Prisma would split a longer one and send the parts together. */
const VALUES_PER_STATEMENT = 32766
const ROWS_PER_STATEMENT = 1000
/** The longest that a timer of Node.js can wait, almost 25 days. */
const NO_LIMIT = 2 ** 31 - 1

interface Client {
  _engineConfig?: { inlineSchema?: unknown; clientVersion?: unknown; adapter?: unknown }
  $executeRawUnsafe(sql: string): Promise<number>
  $transaction<T>(
    run: (client: Client) => Promise<T>,
    options: { timeout: number; maxWait: number },
  ): Promise<T>
}

interface Query extends Promise<unknown> {
  /** What Prisma uses to put a query in a transaction. */
  requestTransaction(transaction: { kind: 'itx'; id: string }): Promise<unknown>
}

/** A model of the client, with every extension that the client has. */
interface Delegate {
  $name: string
  /** The client from before the last extension. It must not write: that extension would not see it. */
  $parent: Client
  createMany(args: { data: Row[]; skipDuplicates: true }): Query
}

interface Options {
  by: readonly string[]
  data: readonly unknown[]
  createOnly: readonly string[]
  timeout: number
  maxWait: number
}

/**
 * The extension that adds `upsertMany` to every model. The adapter has to go through
 * `withUpsertMany`.
 *
 * ```ts
 * const prisma = new PrismaClient({ adapter }).$extends(upsertMany)
 * ```
 */
export const upsertMany = {
  name: 'upsertmany',
  model: {
    $allModels: {
      /**
       * Creates the rows that do not exist and updates the ones that do, all or nothing.
       *
       * ```ts
       * await prisma.product.upsertMany({ by: ['sku'], data: rows })
       * ```
       */
      upsertMany<T, const By extends UpsertManyKey<T>>(
        this: T,
        options: UpsertManyOptions<T, By>,
      ): Promise<UpsertManyResult> {
        return whenAwaited(() => run(this as Delegate, options))
      },
    },
  },
}

/**
 * Like the queries of Prisma, it only starts when someone waits for it. Otherwise,
 * `prisma.$transaction([prisma.product.upsertMany(...)])`, which is not supported, would fail
 * and still write the rows.
 */
function whenAwaited<T>(start: () => Promise<T>): Promise<T> {
  let started: Promise<T> | undefined
  const promise = () => (started ??= start())
  return {
    then: (resolve, reject) => promise().then(resolve, reject),
    catch: (reject) => promise().catch(reject),
    finally: (done) => promise().finally(done),
    [Symbol.toStringTag]: 'UpsertManyPromise',
  }
}

async function run(delegate: Delegate, given: unknown): Promise<UpsertManyResult> {
  const client = delegate.$parent
  const model = modelOf(client, delegate.$name)
  const options = checkOptions(model, given)
  const groups = prepareRows(model, options.by, options.data)
  if (groups.length === 0) return { count: 0, created: 0, updated: 0 }

  const job = new Job()
  const { timeout, maxWait } = options
  const current = transactionOf(client)
  try {
    if (current === undefined) {
      const write = async (transaction: Client) => {
        const id = transactionOf(transaction)
        if (id === undefined) throw new UpsertManyError('UNEXPECTED', 'The transaction has no id')
        await writeGroups(model, options, groups, job, (args) =>
          delegate.createMany(args).requestTransaction({ kind: 'itx', id }),
        )
      }
      await currentJob.run(job, () => client.$transaction(write, { timeout, maxWait }))
    } else {
      const write = () =>
        writeGroups(model, options, groups, job, (args) => delegate.createMany(args))
      await inTurn(current, () => withSavepoint(client, job, write))
    }
  } catch (error) {
    throw job.failure ?? error
  }
  return { count: job.created + job.updated, created: job.created, updated: job.updated }
}

function modelOf(client: Client, name: string): Model {
  const config = client._engineConfig
  const version = config?.clientVersion
  if (typeof version !== 'string' || !version.startsWith('7.')) {
    const found = typeof version === 'string' ? `This client is from Prisma ${version}` : ''
    throw new UpsertManyError('SETUP', `upsertmany works with Prisma 7. ${found}`.trim())
  }
  if (!isWrapped(config?.adapter)) {
    throw new UpsertManyError(
      'SETUP',
      'The adapter is not ready for upsertMany. Create the client with ' +
        'new PrismaClient({ adapter: withUpsertMany(new PrismaPg(...)) })',
    )
  }
  const schema = config?.inlineSchema
  const model = typeof schema === 'string' ? modelsOf(schema).get(name) : undefined
  if (!model) {
    throw new UpsertManyError('SETUP', `upsertmany could not find ${name} in the Prisma schema`)
  }
  return model
}

function checkOptions(model: Model, given: unknown): Options {
  const invalid = (message: string) => new UpsertManyError('INVALID_OPTIONS', message)
  if (typeof given !== 'object' || given === null) {
    throw invalid('upsertMany needs an object with by and data')
  }
  const {
    by,
    data,
    createOnly = [],
    timeout,
    maxWait,
    ...others
  } = given as Record<string, unknown>
  const [unknown] = Object.keys(others)
  if (unknown !== undefined) throw invalid(`upsertMany has no option called "${unknown}"`)

  if (!Array.isArray(data)) throw invalid('data has to be an array of rows')
  const isKey = (key: string[]) =>
    Array.isArray(by) && key.length === by.length && key.every((name) => by.includes(name))
  if (!model.uniques.some(isKey)) {
    const keys = model.uniques.map((key) => `[${key.map((name) => `'${name}'`).join(', ')}]`)
    throw invalid(
      `by has to be a unique key of ${model.name}` +
        (keys.length > 0 ? `: ${keys.join(' or ')}` : ', and it has none'),
    )
  }
  if (!Array.isArray(createOnly)) throw invalid('createOnly has to be an array of fields')
  for (const name of createOnly as unknown[]) {
    if (typeof name !== 'string' || !model.fields.has(name)) {
      throw invalid(`createOnly has ${JSON.stringify(name)}, which is not a field of ${model.name}`)
    }
  }
  return {
    by: by as string[],
    data,
    createOnly: createOnly as string[],
    timeout: milliseconds('timeout', timeout),
    maxWait: milliseconds('maxWait', maxWait),
  }

  function milliseconds(name: string, value: unknown): number {
    if (value === undefined) return NO_LIMIT
    if (typeof value === 'number' && value > 0) return Math.min(value, NO_LIMIT)
    throw invalid(`${name} has to be a number of milliseconds greater than zero`)
  }
}

async function writeGroups(
  model: Model,
  options: Options,
  groups: Group[],
  job: Job,
  createMany: (args: Parameters<Delegate['createMany']>[0]) => Promise<unknown>,
): Promise<void> {
  // Besides what the rows bring, Prisma writes the defaults that it creates, such as a uuid.
  const size = Math.min(ROWS_PER_STATEMENT, Math.floor(VALUES_PER_STATEMENT / model.fields.size))
  let expected = 0
  for (const { fields, rows } of groups) {
    job.target = targetOf(model, options, fields)
    for (let start = 0; start < rows.length; start += size) {
      const data = rows.slice(start, start + size)
      await currentJob.run(job, async () => {
        await createMany({ data, skipDuplicates: true })
      })
      expected += data.length
      if (job.created + job.updated !== expected) {
        throw (job.failure ??= new UpsertManyError(
          'UNEXPECTED',
          'The database did not confirm every row, so everything was undone. A trigger or a rule ' +
            'may have discarded some, or an extension of Prisma may have changed the query',
        ))
      }
    }
  }
}

/** Only what the rows bring is updated, and never the key or the primary key. */
function targetOf(model: Model, { by, createOnly }: Options, fields: string[]): Target {
  const kept = new Set([...by, ...createOnly, ...model.primaryKey])
  const update = fields.filter((name) => !kept.has(name))
  for (const { name, isUpdatedAt } of model.fields.values()) {
    if (isUpdatedAt && !kept.has(name) && !update.includes(name)) update.push(name)
  }
  // To write a column of a unique key, even with the same value, takes a lock that waits for every
  // transaction that is creating a row with a foreign key to this one.
  const unique = new Set(model.uniques.flat())
  const unchanged = [...model.fields.keys()].find((name) => !unique.has(name)) ?? by[0]!
  const column = (name: string) => model.fields.get(name)!.column
  return {
    schema: model.schema,
    table: model.table,
    key: by.map(column),
    update: update.map(column),
    unchanged: column(unchanged),
  }
}

const TRANSACTION_ID = Symbol.for('prisma.client.transaction.id')
const TRANSACTION_SCOPE = Symbol.for('prisma.client.transaction.scope_context') // Since 7.5

/** The id of the interactive transaction that the client belongs to, if there is one. */
function transactionOf(client: Client): string | undefined {
  const { [TRANSACTION_ID]: id, [TRANSACTION_SCOPE]: scope } = client as {
    [TRANSACTION_ID]?: string
    [TRANSACTION_SCOPE]?: { txId?: string }
  }
  return id ?? scope?.txId
}

const lastOf = new Map<string, Promise<unknown>>()

/** Savepoints of the same transaction can not overlap. */
async function inTurn(transaction: string, work: () => Promise<void>): Promise<void> {
  const previous = lastOf.get(transaction) ?? Promise.resolve()
  const mine = previous.then(work, work)
  lastOf.set(transaction, mine)
  try {
    await mine
  } finally {
    if (lastOf.get(transaction) === mine) lastOf.delete(transaction)
  }
}

let savepoints = 0

/** Someone who catches the error can go on with the transaction, without half of the rows. */
async function withSavepoint(client: Client, job: Job, write: () => Promise<void>): Promise<void> {
  const name = `"upsertmany_${++savepoints}"`
  job.opening = `SAVEPOINT ${name}`
  await currentJob.run(job, async () => {
    await client.$executeRawUnsafe(job.opening!)
  })
  try {
    await write()
  } catch (error) {
    // If this fails too, the transaction is already lost, and the first error says why.
    await client.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => {})
    throw error
  }
  await client.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`)
}
