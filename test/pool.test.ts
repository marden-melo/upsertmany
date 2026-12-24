import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClient, createDatabase, many, slowDown } from './helpers.ts'

const { url, sql } = await createDatabase('pool')
const prisma = createClient(url)

test('more calls than connections wait for their turn', async () => {
  const small = createClient(url, { max: 2 })
  await slowDown(sql, 0.05)
  const calls = Array.from({ length: 60 }, (_, call) =>
    small.product.upsertMany({
      by: ['sku'],
      data: many(2).map((row) => ({ ...row, sku: `${call} ${row.sku}` })),
    }),
  )
  await Promise.all(calls)
  assert.equal(await prisma.product.count(), 120)
})
