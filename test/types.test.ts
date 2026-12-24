import { test } from 'node:test'
import type { createClient } from './helpers.ts'
import type { PrismaClient } from './generated/js/client.js'
import { upsertMany } from '../src/index.ts'

type Client = ReturnType<typeof createClient>

// `tsc` is what checks this file. The code in it never runs.
test('types', () => {})

export async function newGenerator(prisma: Client) {
  const { count, created, updated } = await prisma.product.upsertMany({
    by: ['sku'],
    data: [{ sku: 'a', name: 'A', stock: 1, note: null }, { sku: 'b' }],
    createOnly: ['createdAt'],
    timeout: 1000,
    maxWait: 1000,
  })
  const total: number = count + created + updated
  void total

  // Keys with more than one field, in any order.
  await prisma.product.upsertMany({
    by: ['region', 'ref'],
    data: [{ sku: 'a', region: 'x', ref: 1 }],
  })
  await prisma.product.upsertMany({
    by: ['ref', 'region'],
    data: [{ sku: 'a', region: 'x', ref: 1 }],
  })
  await prisma.stockItem.upsertMany({
    by: ['shop', 'shelf'],
    data: [{ shop: 1, shelf: 'a', amount: 1 }],
  })
  await prisma.tag.upsertMany({ by: ['name'], data: [{ name: 'a' }] as const })
  await prisma.$transaction((tx) => tx.tag.upsertMany({ by: ['name'], data: [{ name: 'a' }] }))

  // @ts-expect-error `name` is not a unique key
  await prisma.product.upsertMany({ by: ['name'], data: [] })
  // @ts-expect-error only half of a key
  await prisma.product.upsertMany({ by: ['region'], data: [] })
  // @ts-expect-error two different keys
  await prisma.product.upsertMany({ by: ['id', 'sku'], data: [] })
  // @ts-expect-error a key has at least one field
  await prisma.product.upsertMany({ by: [], data: [] })
  // @ts-expect-error the name of the key is not a field
  await prisma.stockItem.upsertMany({ by: ['place'], data: [] })
  // @ts-expect-error `by` is needed
  await prisma.product.upsertMany({ data: [] })

  // @ts-expect-error there is no `price`
  await prisma.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', price: 1 }] })
  // @ts-expect-error `stock` is a number
  await prisma.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', stock: '1' }] })
  // @ts-expect-error `sku` is required
  await prisma.product.upsertMany({ by: ['sku'], data: [{ name: 'A' }] })
  // @ts-expect-error a key can not be missing, even if the column is optional
  await prisma.product.upsertMany({ by: ['region', 'ref'], data: [{ sku: 'a', region: 'x' }] })
  const nullKey = [{ sku: 'a', region: 'x', ref: null }]
  // @ts-expect-error a key can not be null
  await prisma.product.upsertMany({ by: ['region', 'ref'], data: nullKey })
  const relation = { create: { name: 'x' } }
  // @ts-expect-error relations can not be written
  await prisma.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', shop: relation }] })

  // @ts-expect-error there is no `price`
  await prisma.product.upsertMany({ by: ['sku'], data: [], createOnly: ['price'] })
  // @ts-expect-error the key is never updated, so it can not be in `createOnly`
  await prisma.product.upsertMany({ by: ['sku'], data: [], createOnly: ['sku'] })
  // @ts-expect-error not a query of Prisma
  await prisma.$transaction([prisma.tag.upsertMany({ by: ['name'], data: [] })])
}

export async function oldGenerator(client: PrismaClient) {
  const prisma = client.$extends(upsertMany)
  await prisma.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', stock: 1 }] })
  await prisma.product.upsertMany({
    by: ['ref', 'region'],
    data: [{ sku: 'a', region: 'x', ref: 1 }],
  })
  // @ts-expect-error `name` is not a unique key
  await prisma.product.upsertMany({ by: ['name'], data: [] })
  // @ts-expect-error there is no `price`
  await prisma.product.upsertMany({ by: ['sku'], data: [{ sku: 'a', price: 1 }] })
}
