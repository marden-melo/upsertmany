import assert from 'node:assert/strict'
import { test } from 'node:test'
import { insertsInto, toUpsert } from '../src/sql.ts'

const target = { schema: undefined, table: 't', key: ['a'], update: ['b'], unchanged: 'c' }
const insert = 'INSERT INTO "public"."t" ("a","b","c") VALUES ($1,$2,DEFAULT), ($3,$4,DEFAULT)'

test('only the end changes', () => {
  assert.equal(
    toUpsert(`${insert} ON CONFLICT DO NOTHING`, target),
    `${insert} ON CONFLICT ("a") DO UPDATE SET "b" = EXCLUDED."b" RETURNING ("t".xmax = 0), "t"."a"::text`,
  )
  assert.match(
    toUpsert(`${insert} ON CONFLICT DO NOTHING`, { ...target, update: [] })!,
    / DO UPDATE SET "c" = "t"\."c" RETURNING /,
  )
})

test('a comment at the end stays there', () => {
  const comment = " /*traceparent='00-1-2-01',x='a*b'*/"
  assert.ok(toUpsert(`${insert} ON CONFLICT DO NOTHING${comment}`, target)!.endsWith(comment))
})

test('names with quotes', () => {
  const sql = 'INSERT INTO "s"."we""ird" ("k""1","b, c") VALUES ($1,$2) ON CONFLICT DO NOTHING'
  const weird = { ...target, schema: 's', table: 'we"ird', key: ['k"1'], update: ['b, c'] }
  assert.match(
    toUpsert(sql, weird)!,
    /ON CONFLICT \("k""1"\) DO UPDATE SET "b, c" = EXCLUDED\."b, c"/,
  )
})

test('any other statement is unknown', () => {
  const end = ' ON CONFLICT DO NOTHING'
  for (const sql of [
    insert,
    `${insert}${end} RETURNING "a"`,
    `${insert}${end}; DELETE FROM "t"`,
    `${insert}${end} /* a */ DELETE /* b */`,
    `${insert} ON CONFLICT ("a") DO NOTHING`,
    `WITH x AS (SELECT 1) ${insert}${end}`,
    `INSERT INTO "t" ("a","b") SELECT 1, 2${end}`,
    `INSERT INTO "public"."u" ("a","b") VALUES ($1,$2)${end}`,
    `INSERT INTO "t" ("a") VALUES ($1)${end}`,
    `INSERT INTO "t" DEFAULT VALUES${end}`,
  ]) {
    assert.equal(toUpsert(sql, target), undefined, sql)
  }
  assert.equal(toUpsert(`${insert}${end}`, { ...target, schema: 'other' }), undefined)
  assert.ok(insertsInto(insert, 't'))
  assert.ok(insertsInto(`  with x as (select 1) insert into "t"`, 't'))
  assert.ok(insertsInto(`WITH x AS (MERGE INTO "t" USING y ON true) SELECT 1`, 't'))
  assert.ok(!insertsInto('SELECT * FROM "t"', 't'))
  assert.ok(!insertsInto('WITH x AS (SELECT * FROM "t") SELECT * FROM x', 't'))
  assert.ok(!insertsInto('INSERT INTO "log" ("a") VALUES ($1)', 't'))
  // Another table can have a column with the name of this one.
  assert.ok(!insertsInto('INSERT INTO "public"."log" ("a","t") VALUES ($1,$2)', 't'))
  assert.ok(!insertsInto('INSERT INTO "t"."log" ("a") VALUES ($1)', 't'))
})
