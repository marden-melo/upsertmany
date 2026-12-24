import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClient, createDatabase, many, slowDown } from './helpers.ts'

const { url, sql } = await createDatabase('time')
const prisma = createClient(url)

test('there is no limit of 5 seconds, which is the default of Prisma', async () => {
  await slowDown(sql, 0.06)
  const { created } = await prisma.product.upsertMany({ by: ['sku'], data: many(100) })
  assert.equal(created, 100)
})
