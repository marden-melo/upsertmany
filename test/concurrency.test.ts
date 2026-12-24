import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClient, createDatabase, many } from './helpers.ts'

const { url, sql } = await createDatabase('concurrency')
const prisma = createClient(url)

test('calls for the same rows in other orders do not deadlock, and each row is counted once', async () => {
  const rows = many(2000)
  for (let round = 0; round < 5; round++) {
    await sql('TRUNCATE products')
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, call) => {
        const data = rows.map((row) => ({ ...row, note: `call ${call}` }))
        if (call % 2) data.reverse()
        return prisma.product.upsertMany({ by: ['sku'], data })
      }),
    )
    assert.equal(
      results.reduce((sum, { created }) => sum + created, 0),
      rows.length,
    )
    // All or nothing: the last call to commit wrote every row.
    const notes = await prisma.product.groupBy({ by: ['note'], _count: true })
    assert.equal(notes.length, 1)
    assert.equal(notes[0]!._count, rows.length)
  }
})

test('the fields of a key in another order do not deadlock either', async () => {
  // The two fields put the rows in opposite orders.
  const rows = Array.from({ length: 4000 }, (_, i) => ({
    shop: 10_000 + i,
    shelf: String(20_000 - i),
    amount: i,
  }))
  for (let round = 0; round < 5; round++) {
    const results = await Promise.all([
      prisma.stockItem.upsertMany({ by: ['shop', 'shelf'], data: rows }),
      prisma.stockItem.upsertMany({ by: ['shelf', 'shop'], data: rows.toReversed() }),
      prisma.stockItem.upsertMany({ by: ['shop', 'shelf'], data: rows.toReversed() }),
      prisma.stockItem.upsertMany({ by: ['shelf', 'shop'], data: rows }),
    ])
    assert.equal(
      results.reduce((sum, { updated }) => sum + updated, 0),
      round === 0 ? 12_000 : 16_000,
    )
  }
})
