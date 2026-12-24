import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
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

test('an extension that changes the rows is seen', async () => {
  const dropping = prisma.$extends({
    query: {
      product: {
        createMany: ({ args, query }) =>
          query({ ...args, data: (args.data as Prisma.ProductCreateManyInput[]).slice(1) }),
      },
    },
  })
  await assert.rejects(dropping.product.upsertMany({ by: ['sku'], data: many(3) }), {
    code: 'UNEXPECTED',
  })
  assert.equal(await prisma.product.count(), 0)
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
