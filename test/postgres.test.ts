import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import pg from 'pg'
import { createClient, createDatabase } from './helpers.ts'

const { url, sql } = await createDatabase('postgres')
const prisma = createClient(url)

const upsert = (amount: number, shelves = ['a', 'b']) =>
  prisma.stockItem.upsertMany({
    by: ['shop', 'shelf'],
    data: shelves.map((shelf) => ({ shop: 1, shelf, amount })),
  })

const total = async () => (await prisma.stockItem.aggregate({ _sum: { amount: true } }))._sum.amount

beforeEach(() => sql('TRUNCATE warehouse.products, products, "Shop" CASCADE'))

test('counts right while other transactions lock the rows', async () => {
  const names = ['a', 'b', 'c'].map((name) => ({ name }))
  await prisma.shop.createMany({
    data: names.slice(0, 2).map((row, id) => ({ id: id + 100, ...row })),
  })
  const other = new pg.Client({ connectionString: url })
  await other.connect()
  try {
    // A foreign key puts a lock on the shop, which an update can share.
    await other.query('BEGIN')
    await other.query(
      `INSERT INTO products (sku_code, shop_id, updated_at) VALUES ('x', 100, now())`,
    )
    const result = await prisma.shop.upsertMany({ by: ['name'], data: names })
    assert.deepEqual(result, { count: 3, created: 1, updated: 2 })
    await other.query('COMMIT')
    const again = await prisma.shop.upsertMany({ by: ['name'], data: names })
    assert.deepEqual(again, { count: 3, created: 0, updated: 3 })
  } finally {
    await other.end()
  }
})

test('rows that another transaction is creating are updated when it ends', async () => {
  const other = new pg.Client({ connectionString: url })
  await other.connect()
  try {
    await other.query('BEGIN')
    await other.query(`INSERT INTO warehouse.products VALUES (1, 'a', 0)`)
    const waiting = upsert(5)
    const early = new Promise((resolve) => setTimeout(resolve, 300, 'still waiting'))
    assert.equal(await Promise.race([waiting, early]), 'still waiting')
    await other.query('COMMIT')
    assert.deepEqual(await waiting, { count: 2, created: 1, updated: 1 })
  } finally {
    await other.end()
  }
  assert.equal(await total(), 10)
})

test('triggers run, and what they write stays', async () => {
  await sql(`
    CREATE FUNCTION double() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.amount := NEW.amount * 2; RETURN NEW; END $$;
    CREATE TRIGGER double BEFORE UPDATE ON warehouse.products
      FOR EACH ROW EXECUTE FUNCTION double()`)
  await upsert(1)
  assert.deepEqual(await upsert(3), { count: 2, created: 0, updated: 2 })
  assert.equal(await total(), 12)
  await sql('DROP TRIGGER double ON warehouse.products')
})

test('a trigger that turns two keys into one does not hide a row', async () => {
  await sql(`
    CREATE FUNCTION same() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN NEW.shelf := 'same'; RETURN NEW; END $$;
    CREATE TRIGGER same BEFORE INSERT ON warehouse.products
      FOR EACH ROW EXECUTE FUNCTION same()`)
  await assert.rejects(upsert(1), { code: 'DUPLICATE_KEY' })
  assert.equal(await prisma.stockItem.count(), 0)
  await sql('DROP TRIGGER same ON warehouse.products')
})

test('an error of a trigger is not taken for one of the table or of the rows', async () => {
  const failing = async (body: string) => {
    await sql(`
      CREATE OR REPLACE FUNCTION failing() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN ${body} RETURN NEW; END $$;
      CREATE OR REPLACE TRIGGER failing BEFORE INSERT ON warehouse.products
        FOR EACH ROW EXECUTE FUNCTION failing()`)
    return upsert(1).then(
      () => new Error('it did not fail'),
      (error: unknown) => error as Error,
    )
  }
  try {
    for (const [body, message] of [
      // The codes of a repeated key, of a missing index and of a table with partitions.
      ['NEW.amount := (SELECT * FROM generate_series(1, 2));', /more than one row returned/],
      [`RAISE EXCEPTION 'mine' USING ERRCODE = '42P10';`, /mine/],
      [`RAISE EXCEPTION 'mine' USING ERRCODE = '0A000';`, /mine/],
    ] as const) {
      const error = await failing(body)
      assert.notEqual(error.name, 'UpsertManyError', body)
      assert.match(error.message, message)
    }
  } finally {
    await sql('DROP TRIGGER failing ON warehouse.products')
  }
  assert.equal(await prisma.stockItem.count(), 0)
})

test('a table with rules is refused, and nothing is written', async () => {
  await sql(`CREATE RULE nothing AS ON UPDATE TO warehouse.products WHERE false DO INSTEAD NOTHING`)
  try {
    await assert.rejects(upsert(1), { code: 'UNSUPPORTED_TABLE', message: /rules/ })
  } finally {
    await sql('DROP RULE nothing ON warehouse.products')
  }
  assert.equal(await prisma.stockItem.count(), 0)
})

test('a table with partitions is refused, and nothing is written', async () => {
  await sql(`
    DROP TABLE warehouse.products;
    CREATE TABLE warehouse.products
      (shop int, shelf text, amount int NOT NULL, PRIMARY KEY (shop, shelf)) PARTITION BY LIST (shelf);
    CREATE TABLE warehouse.part_a PARTITION OF warehouse.products FOR VALUES IN ('a');
    CREATE TABLE warehouse.part_b PARTITION OF warehouse.products FOR VALUES IN ('b', 'c')`)
  await assert.rejects(upsert(1), { code: 'UNSUPPORTED_TABLE', message: /partitions/ })
  assert.equal(await prisma.stockItem.count(), 0)
})
