import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createClient, createDatabase } from './helpers.ts'
import { random, randomRow } from './random-row.ts'

const { url } = await createDatabase('differential')
const prisma = createClient(url)

type FullRow = ReturnType<typeof randomRow>
/** What a real import looks like: some rows leave out the fields that they do not know. */
const optional = [
  'order', 'textN', 'boolN', 'bigN', 'decN', 'tsN', 'jsonN', 'bytesN', 'status', 'statusN', 'xml', 'tags', 'ints',
] as const satisfies (keyof FullRow)[] // prettier-ignore

/** The number of cells that are different, for each column. */
async function differences(): Promise<Record<string, number>> {
  const columns = await prisma.$queryRaw<{ name: string }[]>`
    SELECT column_name::text AS name FROM information_schema.columns
    WHERE table_name = 'reference' AND column_name NOT IN ('created_at', 'updated_at')`
  assert.equal(columns.length, 45)
  const counts = columns.map(
    ({ name }) =>
      `count(*) FILTER (WHERE a."${name}"::text IS DISTINCT FROM b."${name}"::text)::int AS "${name}"`,
  )
  const [result] = await prisma.$queryRawUnsafe<Record<string, number>[]>(
    `SELECT ${counts.join(', ')} FROM "reference" a FULL JOIN "sub-Ject" b USING (tenant_id, "sku code")`,
  )
  return Object.fromEntries(Object.entries(result!).filter(([, count]) => count > 0))
}

test('leaves the table exactly as one upsert for each row would', async () => {
  const next = random(20261224)
  let expected = 0
  for (let round = 1; round <= 6; round++) {
    const rows: FullRow[] = []
    // Around half of the keys are already there from the rounds before.
    for (let index = round * 40; index < round * 40 + 120; index++) {
      if (next() < 0.2) continue
      const row = randomRow(index, round)
      for (const name of optional) if (next() < 0.03) Object.assign(row, { [name]: undefined })
      rows.push(row)
    }
    let created = 0
    for (const row of rows) {
      const { id, tenant, code, ...update } = row
      const where = { tenant_code: { tenant, code } }
      const saved = await prisma.reference.upsert({
        where,
        create: row,
        update,
        select: { id: true },
      })
      if (saved.id === id) created++
    }
    const result = await prisma.subject.upsertMany({ by: ['tenant', 'code'], data: rows })
    assert.deepEqual(result, { count: rows.length, created, updated: rows.length - created })
    assert.deepEqual(await differences(), {})
    expected += created
    assert.equal(await prisma.subject.count(), expected)
  }
  assert.ok(expected > 200, 'the rounds have to create and update')

  // The comparison itself has to be able to fail.
  await prisma.$executeRaw`UPDATE "sub-Ject" SET "real" = "real" + 1 WHERE "sku code" = 'sku 200'`
  assert.deepEqual(await differences(), { real: 1 })
})

test('more rows than one statement can take', async () => {
  await prisma.$executeRaw`TRUNCATE "reference", "sub-Ject"`
  const first = Array.from({ length: 1000 }, (_, index) => randomRow(index * 2, 1))
  const second = Array.from({ length: 2000 }, (_, index) => randomRow(index, 2))
  await prisma.reference.createMany({ data: second })
  await prisma.subject.createMany({ data: first })
  const result = await prisma.subject.upsertMany({ by: ['code', 'tenant'], data: second })
  assert.deepEqual(result, { count: 2000, created: 1000, updated: 1000 })
  // The rows that were already there keep their primary key.
  assert.deepEqual(await differences(), { everything_id: 1000 })
})
