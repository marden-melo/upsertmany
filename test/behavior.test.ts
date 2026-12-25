import assert from 'node:assert/strict'
import { test, beforeEach } from 'node:test'
import { skip } from '@prisma/client/runtime/client'
import { UpsertManyError } from '../src/index.ts'
import { createClient, createDatabase } from './helpers.ts'
import { randomRow } from './random-row.ts'
import { Prisma } from './generated/client/client.ts'

const { url, sql } = await createDatabase('behavior')
const prisma = createClient(url)

beforeEach(() =>
  sql('TRUNCATE products, "Shop", "Tag", "Keys", warehouse.products RESTART IDENTITY CASCADE'),
)

const products = () =>
  prisma.product.findMany({
    orderBy: { sku: 'asc' },
    select: { sku: true, name: true, stock: true, note: true },
  })

function fails(code: UpsertManyError['code'], message: RegExp, rows: number[] = []) {
  return (error: unknown) => {
    assert.ok(error instanceof UpsertManyError, `another error: ${String(error)}`)
    assert.equal(error.code, code, error.message)
    assert.match(error.message, message)
    assert.deepEqual(error.rows, rows)
    return true
  }
}

test('creates and updates, and counts each', async () => {
  await prisma.product.create({ data: { sku: 'b', name: 'old', stock: 5, note: 'keep' } })
  const result = await prisma.product.upsertMany({
    by: ['sku'],
    data: [
      { sku: 'a', name: 'A' },
      { sku: 'b', name: 'B' },
    ],
  })
  assert.deepEqual(result, { count: 2, created: 1, updated: 1 })
  assert.deepEqual(await products(), [
    { sku: 'a', name: 'A', stock: 0, note: null },
    // What the row did not bring stays, instead of going back to the default.
    { sku: 'b', name: 'B', stock: 5, note: 'keep' },
  ])
})

test('rows with different fields only touch their own', async () => {
  await prisma.product.createMany({
    data: ['a', 'b', 'c'].map((sku) => ({ sku, stock: 5, note: 'n' })),
  })
  const result = await prisma.product.upsertMany({
    by: ['sku'],
    data: [
      { sku: 'a', stock: 1 },
      { sku: 'b', note: null },
      { sku: 'c', stock: undefined, name: 'C' },
      { sku: 'd', stock: 4 },
    ],
  })
  assert.deepEqual(result, { count: 4, created: 1, updated: 3 })
  assert.deepEqual(await products(), [
    { sku: 'a', name: 'none } " // @@map(', stock: 1, note: 'n' },
    { sku: 'b', name: 'none } " // @@map(', stock: 5, note: null },
    { sku: 'c', name: 'C', stock: 5, note: 'n' },
    { sku: 'd', name: 'none } " // @@map(', stock: 4, note: null },
  ])
})

test('keeps the primary key and the creation date, and moves @updatedAt', async () => {
  const before = await prisma.product.create({ data: { sku: 'a' } })
  await new Promise((resolve) => setTimeout(resolve, 5))
  await prisma.product.upsertMany({ by: ['sku'], data: [{ id: 999, sku: 'a', stock: 1 }] })
  const after = await prisma.product.findUniqueOrThrow({ where: { sku: 'a' } })
  assert.equal(after.id, before.id)
  assert.deepEqual(after.createdAt, before.createdAt)
  assert.ok(after.updatedAt > before.updatedAt)

  // Even if the rows bring nothing besides the key, like an upsert with an empty update.
  await new Promise((resolve) => setTimeout(resolve, 5))
  await prisma.product.upsertMany({ by: ['sku'], data: [{ sku: 'a' }] })
  const last = await prisma.product.findUniqueOrThrow({ where: { sku: 'a' } })
  assert.ok(last.updatedAt > after.updatedAt)
})

test('an @updatedAt that Prisma ignores stays as it is', async () => {
  const upsert = (city: string) =>
    prisma.shop.upsertMany({ by: ['name'], data: [{ name: 'a', city }] })
  await upsert('x')
  await sql(`UPDATE "Shop" SET "seenAt" = '2020-01-01'`)
  assert.deepEqual(await upsert('y'), { count: 1, created: 0, updated: 1 })
  const shops = await prisma.$queryRaw`SELECT city, "seenAt"::text AS seen FROM "Shop"`
  assert.deepEqual(shops, [{ city: 'y', seen: '2020-01-01 00:00:00' }])
})

test('createOnly is written once', async () => {
  const old = new Date('2020-01-01')
  const upsert = (createdAt: Date, note: string) =>
    prisma.product.upsertMany({
      by: ['sku'],
      data: [{ sku: 'a', createdAt, note }],
      createOnly: ['createdAt'],
    })
  await upsert(old, 'first')
  await upsert(new Date(), 'second')
  const { createdAt, note } = await prisma.product.findUniqueOrThrow({ where: { sku: 'a' } })
  assert.deepEqual({ createdAt, note }, { createdAt: old, note: 'second' })
})

test('a table where there is nothing to update', async () => {
  await prisma.tag.create({ data: { name: 'a' } })
  const result = await prisma.tag.upsertMany({ by: ['name'], data: [{ name: 'a' }, { name: 'b' }] })
  assert.deepEqual(result, { count: 2, created: 1, updated: 1 })
})

test('no rows', async () => {
  const nothing = { count: 0, created: 0, updated: 0 }
  assert.deepEqual(await prisma.product.upsertMany({ by: ['sku'], data: [] }), nothing)
})

test('a table of another schema with the same name', async () => {
  const data = [{ shop: 1, shelf: 'a', amount: 3 }]
  await prisma.stockItem.upsertMany({ by: ['shelf', 'shop'], data })
  const again = await prisma.stockItem.upsertMany({
    by: ['shop', 'shelf'],
    data: [{ ...data[0]!, amount: 4 }],
  })
  assert.deepEqual(again, { count: 1, created: 0, updated: 1 })
  assert.deepEqual(await prisma.stockItem.findMany(), [{ shop: 1, shelf: 'a', amount: 4 }])
  assert.equal(await prisma.product.count(), 0)
})

test('the key can be of any type', async () => {
  const moment = new Date('2026-12-24T12:34:56.789Z')
  const row = {
    id: 1,
    uuid: '6F9619FF-8B86-D011-B42D-00CF4FC964FF',
    big: 9007199254740993n,
    decimal: new Prisma.Decimal('1.50'),
    moment,
    day: new Date('2026-12-24'),
    bytes: Uint8Array.from([0, 255]),
    status: 'PAUSED' as const,
    double: 0.1,
    email: 'Ana@example.com',
  }
  await prisma.keys.create({ data: row })
  let value = 0
  const check = async (upsert: (value: number) => Promise<unknown>) => {
    assert.deepEqual(await upsert(++value), { count: 1, created: 0, updated: 1 })
    const [saved, ...others] = await prisma.keys.findMany()
    assert.equal(others.length, 0)
    assert.equal(saved!.value, value)
    assert.equal(saved!.email, row.email)
  }
  const { uuid, big, day, bytes, status, double } = row
  await check((value) => prisma.keys.upsertMany({ by: ['id'], data: [{ id: 1, value }] }))
  await check((value) => prisma.keys.upsertMany({ by: ['uuid'], data: [{ id: 2, uuid, value }] }))
  await check((value) => prisma.keys.upsertMany({ by: ['big'], data: [{ id: 2, big, value }] }))
  await check((value) =>
    prisma.keys.upsertMany({ by: ['decimal'], data: [{ id: 2, decimal: '1.5', value }] }),
  )
  await check((value) =>
    prisma.keys.upsertMany({ by: ['moment'], data: [{ id: 2, moment, value }] }),
  )
  await check((value) => prisma.keys.upsertMany({ by: ['day'], data: [{ id: 2, day, value }] }))
  await check((value) => prisma.keys.upsertMany({ by: ['bytes'], data: [{ id: 2, bytes, value }] }))
  await check((value) =>
    prisma.keys.upsertMany({ by: ['status'], data: [{ id: 2, status, value }] }),
  )
  await check((value) =>
    prisma.keys.upsertMany({ by: ['double'], data: [{ id: 2, double, value }] }),
  )
  await check((value) =>
    prisma.keys.upsertMany({ by: ['email'], data: [{ id: 2, email: 'ANA@example.com', value }] }),
  )
})

test('refuses two rows with the same key, before writing', async () => {
  await assert.rejects(
    prisma.product.upsertMany({
      by: ['sku'],
      data: [{ sku: 'x' }, { sku: 'secret' }, { sku: 'secret' }],
    }),
    (error: Error) => {
      assert.doesNotMatch(error.message, /secret/, 'values do not go into messages')
      return fails('DUPLICATE_KEY', /data\[1\] and data\[2\] have the same sku/, [1, 2])(error)
    },
  )
  const sameKey = fails('DUPLICATE_KEY', /data\[0\] and data\[1\]/, [0, 1])
  const keys = prisma.keys
  const day = new Date(0)
  await assert.rejects(
    keys.upsertMany({
      by: ['decimal'],
      data: [
        { id: 1, decimal: '1.50' },
        { id: 2, decimal: '15e-1' },
      ],
    }),
    sameKey,
  )
  await assert.rejects(
    keys.upsertMany({
      by: ['moment'],
      data: [
        { id: 1, moment: day },
        { id: 2, moment: day.toISOString() },
      ],
    }),
    sameKey,
  )
  await assert.rejects(
    keys.upsertMany({
      by: ['double'],
      data: [
        { id: 1, double: 0 },
        { id: 2, double: -0 },
      ],
    }),
    sameKey,
  )
  await assert.rejects(
    keys.upsertMany({
      by: ['big'],
      data: [
        { id: 1, big: 1 },
        { id: 2, big: 1n },
      ],
    }),
    sameKey,
  )
  assert.equal(await prisma.product.count(), 0)
  assert.equal(await prisma.keys.count(), 0)
})

test('refuses two rows that only the database sees as the same', async () => {
  const seenByDatabase = fails('DUPLICATE_KEY', /To the database/)
  await assert.rejects(
    prisma.keys.upsertMany({
      by: ['email'],
      data: [
        { id: 1, email: 'a@b.c' },
        { id: 2, email: 'A@B.C' },
      ],
    }),
    seenByDatabase,
  )
  // In two statements, where PostgreSQL would let the second row overwrite the first.
  await assert.rejects(
    prisma.keys.upsertMany({
      by: ['email'],
      data: [
        { id: 1, email: 'a@b.c' },
        { id: 2, email: 'A@B.C', value: 1 },
      ],
    }),
    seenByDatabase,
  )
  await assert.rejects(
    prisma.keys.upsertMany({
      by: ['day'],
      data: [
        { id: 1, day: '2026-12-24T01:00:00Z' },
        { id: 2, day: '2026-12-24T02:00:00Z' },
      ],
    }),
    seenByDatabase,
  )
  assert.equal(await prisma.keys.count(), 0)
})

test('refuses a key without a value', async () => {
  const data = [
    { sku: 'a', region: 'x', ref: 1 },
    { sku: 'b', region: null, ref: 1 },
  ]
  await assert.rejects(
    prisma.product.upsertMany({ by: ['region', 'ref'], data: data as never }),
    fails('INVALID_ROW', /data\[1\] has no value in "region".*inserted again/, [1]),
  )
  await assert.rejects(
    prisma.product.upsertMany({
      by: ['region', 'ref'],
      data: [{ sku: 'a', region: 'x' }] as never,
    }),
    fails('INVALID_ROW', /no value in "ref"/, [0]),
  )
  assert.equal(await prisma.product.count(), 0)
})

test('refuses what the types would refuse', async () => {
  const upsert = (options: unknown) => prisma.product.upsertMany(options as never)
  const option = (message: RegExp) => fails('INVALID_OPTIONS', message)
  await assert.rejects(upsert(undefined), option(/needs an object/))
  await assert.rejects(upsert({ by: ['sku'] }), option(/data has to be an array/))
  await assert.rejects(
    upsert({ by: ['sku'], data: [], update: {} }),
    option(/no option called "update"/),
  )
  const keys = option(/unique key of Product: \['id'\] or \['sku'\] or \['region', 'ref'\]/)
  for (const by of [
    undefined,
    'sku',
    [],
    ['name'],
    ['region'],
    ['sku', 'sku'],
    ['region', 'region'],
    ['id', 'sku'],
  ]) {
    await assert.rejects(upsert({ by, data: [] }), keys)
  }
  await assert.rejects(
    upsert({ by: ['sku'], data: [], createOnly: ['x'] }),
    option(/createOnly has "x"/),
  )
  await assert.rejects(upsert({ by: ['sku'], data: [], timeout: 0 }), option(/timeout has to be/))
  await assert.rejects(
    upsert({ by: ['sku'], data: [{ sku: 'a', price: 1 }] }),
    fails('INVALID_ROW', /"price"/, [0]),
  )
  await assert.rejects(
    upsert({ by: ['sku'], data: [{ sku: 'a', shop: {} }] }),
    fails('INVALID_ROW', /"shop"/, [0]),
  )
  await assert.rejects(
    upsert({ by: ['sku'], data: [null] }),
    fails('INVALID_ROW', /not an object/, [0]),
  )
  await assert.rejects(
    upsert({ by: ['sku'], data: new Array(1) }),
    fails('INVALID_ROW', /not an object/, [0]),
  )
  // A wrong type is seen by Prisma itself.
  await assert.rejects(upsert({ by: ['sku'], data: [{ sku: 'a', stock: 'x' }] }), {
    name: 'PrismaClientValidationError',
  })
  assert.equal(await prisma.product.count(), 0)
})

test('Prisma.skip is the same as undefined', async () => {
  await prisma.product.create({ data: { sku: 'a', stock: 5 } })
  const data = [{ sku: 'a', stock: skip, note: 'x' }]
  await prisma.product.upsertMany({ by: ['sku'], data: data as never })
  assert.deepEqual(await products(), [
    { sku: 'a', name: 'none } " // @@map(', stock: 5, note: 'x' },
  ])
})

test('a JSON value that looks like Prisma.skip is still a value', async () => {
  const [row] = [randomRow(1, 1)]
  const upsert = (jsonN: object) =>
    prisma.subject.upsertMany({ by: ['tenant', 'code'], data: [{ ...row!, jsonN }] })
  await upsert({ old: 1 })
  await upsert({ ifUndefined: 'x' })
  const saved = await prisma.subject.findFirstOrThrow({ select: { jsonN: true } })
  assert.deepEqual(saved.jsonN, { ifUndefined: 'x' })
})
