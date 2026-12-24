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
