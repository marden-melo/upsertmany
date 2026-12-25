import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { PrismaPg } from '@prisma/adapter-pg'
import { upsertMany, UpsertManyError, withUpsertMany } from '../src/index.ts'
import { createClient, createDatabase, many } from './helpers.ts'
import { Prisma, PrismaClient } from './generated/client/client.ts'

const { url, sql } = await createDatabase('transactions')
const prisma = createClient(url)

beforeEach(() =>
  sql(`
    DROP TRIGGER IF EXISTS test ON products;
    TRUNCATE products, "Shop", "Tag" RESTART IDENTITY CASCADE`),
)

const trigger = (body: string, when = 'BEFORE') =>
  sql(`
    CREATE OR REPLACE FUNCTION test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} END $$;
    CREATE TRIGGER test ${when} INSERT OR UPDATE ON products FOR EACH ROW EXECUTE FUNCTION test()`)

test('a failure in the last rows undoes the first ones', async () => {
  await trigger(`IF NEW.stock = 5999 THEN RAISE EXCEPTION 'no'; END IF; RETURN NEW;`)
  await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data: many() }), /no/)
  assert.equal(await prisma.product.count(), 0)
})

test('a value that Prisma refuses in the last rows undoes the first ones', async () => {
  const data = [...many(), { sku: 'z', stock: 'x' as never }]
  await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data }), {
    name: 'PrismaClientValidationError',
  })
  assert.equal(await prisma.product.count(), 0)
})

test('a connection that dies in the middle leaves nothing', async () => {
  await trigger(
    `IF NEW.stock = 5999 THEN PERFORM pg_terminate_backend(pg_backend_pid()); END IF; RETURN NEW;`,
  )
  await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data: many() }))
  assert.equal(await prisma.product.count(), 0)
  // And the client goes on working.
  await sql('DROP TRIGGER test ON products')
  assert.equal((await prisma.product.upsertMany({ by: ['sku'], data: many(10) })).created, 10)
})

test('the timeout undoes everything', async () => {
  await trigger('PERFORM pg_sleep(0.02); RETURN NEW;')
  await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data: many(50), timeout: 200 }))
  assert.equal(await prisma.product.count(), 0)
})

test('a trigger that discards rows is an error, and not a wrong count', async () => {
  await trigger('IF NEW.stock = 3 THEN RETURN NULL; END IF; RETURN NEW;')
  await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data: many(10) }), {
    name: 'UpsertManyError',
    code: 'UNEXPECTED',
    message: /did not confirm every row/,
  })
  assert.equal(await prisma.product.count(), 0)
})

test('a conflict on another unique key is the usual error of Prisma', async () => {
  await prisma.product.create({ data: { sku: 'a', region: 'x', ref: 1 } })
  const data = [{ sku: 'b', region: 'x', ref: 1 }]
  await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data }), { code: 'P2002' })
})

test('a unique index that the database does not have', async () => {
  await sql('ALTER INDEX products_sku_code_key RENAME TO x; DROP INDEX x')
  try {
    await assert.rejects(prisma.product.upsertMany({ by: ['sku'], data: many(1) }), {
      name: 'UpsertManyError',
      code: 'NO_UNIQUE_INDEX',
      message: /"products" has no unique index on exactly sku_code/,
    })
  } finally {
    await sql('CREATE UNIQUE INDEX products_sku_code_key ON products (sku_code)')
  }
})

test('takes part in an interactive transaction', async () => {
  await assert.rejects(
    prisma.$transaction(async (tx) => {
      await tx.shop.create({ data: { name: 'x' } })
      const result = await tx.product.upsertMany({ by: ['sku'], data: many(3) })
      assert.equal(result.created, 3)
      assert.equal(await tx.product.count(), 3)
      assert.equal(await prisma.product.count(), 0, 'nobody outside can see it yet')
      throw new Error('changed my mind')
    }),
    /changed my mind/,
  )
  assert.equal(await prisma.product.count(), 0)

  await prisma.$transaction(async (tx) => {
    await tx.product.create({ data: { sku: '000001' } })
    // A row that was created in this same transaction already exists.
    const result = await tx.product.upsertMany({ by: ['sku'], data: many(3) })
    assert.deepEqual(result, { count: 3, created: 2, updated: 1 })
    const again = await tx.product.upsertMany({ by: ['sku'], data: many(4) })
    assert.deepEqual(again, { count: 4, created: 1, updated: 3 })
  })
  assert.equal(await prisma.product.count(), 4)
})

test('an error that is caught in an interactive transaction leaves the rest of it whole', async () => {
  await trigger(`IF NEW.stock = 5999 THEN RAISE EXCEPTION 'no'; END IF; RETURN NEW;`)
  await prisma.$transaction(
    async (tx) => {
      await tx.tag.create({ data: { name: 'before' } })
      await assert.rejects(tx.product.upsertMany({ by: ['sku'], data: many() }), /no/)
      assert.equal(await tx.product.count(), 0)
      await tx.product.upsertMany({ by: ['sku'], data: many(2) })
    },
    { timeout: 30_000 },
  )
  assert.equal(await prisma.tag.count(), 1)
  assert.equal(await prisma.product.count(), 2)
})

test('two calls at the same time in one interactive transaction', async () => {
  await prisma.$transaction(async (tx) => {
    const results = await Promise.allSettled([
      tx.product.upsertMany({ by: ['sku'], data: many(5) }),
      tx.product.upsertMany({ by: ['sku'], data: [{ sku: 'x', stock: 'x' as never }] }),
      tx.tag.upsertMany({ by: ['name'], data: [{ name: 'a' }] }),
    ])
    assert.deepEqual(
      results.map(({ status }) => status),
      ['fulfilled', 'rejected', 'fulfilled'],
    )
  })
  assert.equal(await prisma.product.count(), 5)
  assert.equal(await prisma.tag.count(), 1)
})

test('$transaction with an array is refused, and writes nothing', async () => {
  const calls = [prisma.product.upsertMany({ by: ['sku'], data: many(5) })]
  await assert.rejects(async () => prisma.$transaction(calls as never), /Prisma Client promises/)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.equal(await prisma.product.count(), 0)
})

test('runs once, even if it is awaited twice', async () => {
  const call = prisma.product.upsertMany({ by: ['sku'], data: many(5) })
  assert.equal(await call, await call)
  let done = false
  await prisma.product.upsertMany({ by: ['sku'], data: [] }).finally(() => (done = true))
  assert.ok(done)
})

test('what happens at the same time is not touched', async () => {
  const [, plain] = await Promise.all([
    prisma.product.upsertMany({ by: ['sku'], data: many(3000) }),
    prisma.tag.createMany({ data: [{ name: 'a' }, { name: 'a' }], skipDuplicates: true }),
  ])
  assert.equal(plain.count, 1)
  await prisma.product.createMany({ data: [{ sku: '000001', stock: 77 }], skipDuplicates: true })
  const { stock } = await prisma.product.findUniqueOrThrow({ where: { sku: '000001' } })
  assert.equal(stock, 1, 'createMany still skips what exists')
})

test('a client that was not set up is refused, before writing', async () => {
  const adapter = new PrismaPg({ connectionString: url })
  const bare = new PrismaClient({ adapter }).$extends(upsertMany)
  try {
    const setup = { name: 'UpsertManyError', code: 'SETUP', message: /withUpsertMany/ }
    await assert.rejects(bare.product.upsertMany({ by: ['sku'], data: many(1) }), setup)
    await assert.rejects(
      bare.$transaction((tx) => tx.product.upsertMany({ by: ['sku'], data: many(1) })),
      setup,
    )
    assert.equal(await prisma.product.count(), 0)
  } finally {
    await bare.$disconnect()
  }
  assert.throws(
    () => withUpsertMany({ provider: 'mysql', connect: async () => {} }),
    UpsertManyError,
  )
  const wrapped = withUpsertMany(adapter)
  assert.equal(withUpsertMany(wrapped), wrapped)
})

test('an adapter without transactions is refused, before writing', async () => {
  // What PrismaNeonHttp of @prisma/adapter-neon does. `connect` is the same for both.
  const http = (message: string) => {
    const adapter = new PrismaPg({ connectionString: url })
    const connect = adapter.connect.bind(adapter)
    adapter.connect = async () =>
      Object.assign(await connect(), { startTransaction: () => Promise.reject(new Error(message)) })
    const client = new PrismaClient({ adapter: withUpsertMany(adapter) })
    after(() => client.$disconnect())
    return client.$extends(upsertMany).product.upsertMany({ by: ['sku'], data: many(1) })
  }
  await assert.rejects(http('Transactions are not supported in HTTP mode'), {
    name: 'UpsertManyError',
    code: 'SETUP',
    message: /PrismaNeon, and not PrismaNeonHttp/,
  })
  await assert.rejects(http('timeout exceeded when trying to connect'), {
    message: /timeout exceeded/,
  })
  assert.equal(await prisma.product.count(), 0)
})

test('an extension that runs each query in its own transaction is refused', async () => {
  const separate = prisma.$extends((client) =>
    client.$extends({
      query: {
        $allModels: {
          async createMany({ args, query }) {
            const [, result] = await prisma.$transaction([
              prisma.$executeRaw`SELECT set_config('app.tenant', '1', true)`,
              query(args) as never,
            ])
            return result
          },
        },
      },
    }),
  )
  const refused = {
    name: 'UpsertManyError',
    code: 'UNEXPECTED',
    message: /outside of the transaction/,
  }
  await assert.rejects(separate.product.upsertMany({ by: ['sku'], data: many(1) }), refused)
  await separate.$transaction(async (tx) => {
    await assert.rejects(tx.product.upsertMany({ by: ['sku'], data: many(1) }), refused)
  })
  assert.equal(await prisma.product.count(), 0)
})

type Rows = Prisma.ProductCreateManyInput[]
/** An extension that changes what createMany gets. */
const changing = (change: (rows: Rows) => unknown[]) =>
  prisma.$extends({
    query: {
      product: {
        createMany: ({ args, query }) =>
          query({ ...args, data: change(args.data as Rows) as Rows }),
      },
    },
  })
const unexpected = { name: 'UpsertManyError', code: 'UNEXPECTED' }

test('an extension that discards rows is refused', async () => {
  const client = changing((rows) => rows.slice(1))
  await assert.rejects(client.product.upsertMany({ by: ['sku'], data: many(3) }), unexpected)
  assert.equal(await prisma.product.count(), 0)
})

test('a field that an extension adds is also updated', async () => {
  await prisma.product.create({ data: { sku: 'a', stock: 5, name: 'old', note: 'old' } })
  // `note` has no default, and `name` has one, which Prisma would write anyway.
  const client = changing((rows) => rows.map((row) => ({ ...row, note: 'new', name: 'new' })))
  await client.product.upsertMany({ by: ['sku'], data: [{ sku: 'a' }] })
  const { name, note, stock } = await prisma.product.findFirstOrThrow()
  assert.deepEqual({ name, note, stock }, { name: 'new', note: 'new', stock: 5 })
})

test('a field that an extension removes stays as it is', async () => {
  const data = [
    { sku: 'a', stock: -1 },
    { sku: 'b', stock: 8 },
  ]
  const stocks = async () =>
    (await prisma.product.findMany({ orderBy: { sku: 'asc' } })).map(({ stock }) => stock)
  await prisma.product.createMany({ data: data.map((row) => ({ ...row, stock: 5 })) })
  const all = changing((rows) => rows.map((row) => ({ ...row, stock: undefined })))
  await all.product.upsertMany({ by: ['sku'], data })
  assert.deepEqual(await stocks(), [5, 5])
  // In only some rows, Prisma would write the default in them, and the update would copy it.
  const some = changing((rows) =>
    rows.map((row) => ({ ...row, stock: row.stock! < 0 ? undefined : row.stock })),
  )
  await assert.rejects(some.product.upsertMany({ by: ['sku'], data }), unexpected)
  assert.deepEqual(await stocks(), [5, 5])
})

test('an extension can write to other tables during the call, also with upsertMany', async () => {
  await prisma.product.create({ data: { sku: 'a', stock: 5 } })
  const run = async (tx: Pick<typeof prisma, 'tag' | 'product'>, name: string) => {
    const client = prisma.$extends({
      query: {
        product: {
          async createMany({ args, query }) {
            await tx.tag.createMany({ data: [{ name: `${name} 1` }] })
            await tx.tag.upsertMany({ by: ['name'], data: [{ name: `${name} 1` }, { name }] })
            return query(args)
          },
        },
      },
    })
    return client
  }
  const outside = await run(prisma, 'outside')
  await outside.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', stock: 1 }] })
  let tags: Pick<typeof prisma, 'tag' | 'product'> = prisma
  const inside = await run(
    {
      get tag() {
        return tags.tag
      },
      get product() {
        return tags.product
      },
    },
    'inside',
  )
  await inside.$transaction(async (tx) => {
    tags = tx as never
    await tx.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', stock: 2 }] })
  })
  assert.equal((await prisma.product.findFirstOrThrow()).stock, 2)
  assert.equal(await prisma.tag.count(), 4)

  // The same, with the extension on the other side of ours.
  const adapter = withUpsertMany(new PrismaPg({ connectionString: url }))
  const before = new PrismaClient({ adapter })
    .$extends((client) =>
      client.$extends({
        query: {
          product: {
            async createMany({ args, query }) {
              await prisma.tag.createMany({ data: [{ name: 'before' }] })
              return query(args)
            },
          },
        },
      }),
    )
    .$extends(upsertMany)
  try {
    await before.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', stock: 3 }] })
    assert.equal((await prisma.product.findFirstOrThrow()).stock, 3)
  } finally {
    await before.$disconnect()
  }
})

test('an extension can read the same table during the call', async () => {
  const counts: unknown[] = []
  const client = prisma.$extends({
    query: {
      product: {
        async createMany({ args, query }) {
          counts.push(
            await prisma.$queryRaw`WITH x AS (SELECT * FROM "products") SELECT count(*)::int FROM x`,
          )
          return query(args)
        },
      },
    },
  })
  await client.product.upsertMany({ by: ['sku'], data: many(2) })
  await client.product.upsertMany({ by: ['sku'], data: many(2) })
  assert.deepEqual(counts, [[{ count: 0 }], [{ count: 2 }]])
})

test('extensions from before and after see the rows, inside and outside of a transaction', async () => {
  const seen: string[] = []
  const mark = (name: string) => ({
    query: {
      product: {
        createMany: ({
          args,
          query,
        }: {
          args: object
          query: (args: object) => Promise<unknown>
        }) => {
          seen.push(name)
          const rows = (args as { data: Prisma.ProductCreateManyInput[] }).data
          const data = rows.map((row) => ({ ...row, note: `${row.note ?? ''}${name}` }))
          return query({ ...args, data })
        },
      },
    },
  })
  const adapter = withUpsertMany(new PrismaPg({ connectionString: url }))
  const extended = new PrismaClient({ adapter })
    .$extends(mark('a') as object)
    .$extends(upsertMany)
    .$extends(mark('b') as object)
    .$extends(mark('c') as object) as unknown as typeof prisma
  try {
    const data = [{ sku: 'x', note: '' }]
    await extended.product.upsertMany({ by: ['sku'], data })
    assert.equal((await prisma.product.findFirstOrThrow()).note, seen.join(''))
    assert.deepEqual(seen.sort(), ['a', 'b', 'c'])
    await prisma.product.deleteMany()
    await extended.$transaction((tx) => tx.product.upsertMany({ by: ['sku'], data }))
    assert.equal(seen.length, 6)
    assert.equal((await prisma.product.findFirstOrThrow()).note?.length, 3)
  } finally {
    await extended.$disconnect()
  }
})

// Prisma 7.0 does not have them yet.
const skip = Prisma.prismaVersion.client.startsWith('7.0.')
test('the comments that Prisma can add to each statement', { skip }, async () => {
  const adapter = withUpsertMany(new PrismaPg({ connectionString: url }))
  const comments = [() => ({ route: "/a*b/'c'" })]
  const base = new PrismaClient({ adapter, comments, log: [{ emit: 'event', level: 'query' }] })
  const statements: string[] = []
  base.$on('query', ({ query }) => statements.push(query))
  const commented = base.$extends(upsertMany)
  try {
    await commented.product.upsertMany({ by: ['sku'], data: many(2) })
    const again = await commented.$transaction((tx) =>
      tx.product.upsertMany({ by: ['sku'], data: many(3) }),
    )
    assert.deepEqual(again, { count: 3, created: 1, updated: 2 })
    const inserts = statements.filter((sql) => sql.startsWith('INSERT'))
    assert.equal(inserts.length, 2)
    assert.ok(
      inserts.every((sql) => sql.endsWith('*/')),
      'the comments have to be there',
    )
  } finally {
    await base.$disconnect()
  }
})
