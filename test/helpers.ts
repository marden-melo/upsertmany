import { readFile } from 'node:fs/promises'
import { after } from 'node:test'
import { PrismaPg } from '@prisma/adapter-pg'
import pg from 'pg'
import { upsertMany, withUpsertMany } from '../src/index.ts'
import { PrismaClient } from './generated/client/client.ts'

const server = process.env.TEST_DATABASE_URL
if (!server) {
  throw new Error('Set TEST_DATABASE_URL to a PostgreSQL server where databases can be created')
}

export async function command(url: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

/** Creates a database with the tables of the schema, for one test file. */
export async function createDatabase(name: string): Promise<{ url: string; sql: Sql }> {
  const database = `upsertmany_${name}_${process.pid}`
  await command(server!, `CREATE DATABASE "${database}"`)
  const url = new URL(server!)
  url.pathname = `/${database}`
  const schema = await readFile(new URL('generated/schema.sql', import.meta.url), 'utf8')
  await command(url.href, `CREATE EXTENSION citext; ${schema}`)
  after(() => command(server!, `DROP DATABASE "${database}" WITH (FORCE)`))
  const direct = url.href
  // The clients can go through a pooler, but not what prepares the database.
  if (process.env.TEST_POOLER_URL) url.host = new URL(process.env.TEST_POOLER_URL).host
  return { url: url.href, sql: (text) => command(direct, text) }
}

export type Sql = (text: string) => Promise<void>

export function createClient(url: string, options: { max?: number } = {}) {
  const adapter = withUpsertMany(new PrismaPg({ connectionString: url, max: options.max ?? 10 }))
  const prisma = new PrismaClient({ adapter }).$extends(upsertMany)
  after(() => prisma.$disconnect())
  return prisma
}

/** Enough for more than one statement. */
export const many = (count = 6000) =>
  Array.from({ length: count }, (_, index) => ({
    sku: String(index).padStart(6, '0'),
    stock: index,
  }))

/** Makes each row of products take this many seconds more. */
export const slowDown = (sql: Sql, seconds: number) =>
  sql(`
    CREATE FUNCTION slow() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_sleep(${seconds}); RETURN NEW; END $$;
    CREATE TRIGGER slow BEFORE INSERT ON products FOR EACH ROW EXECUTE FUNCTION slow()`)
