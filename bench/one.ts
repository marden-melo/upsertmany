// One way of writing the rows, in a process of its own. `run.ts` starts it.
import { PrismaPg } from '@prisma/adapter-pg'
import { upsertMany, withUpsertMany } from '../src/index.ts'
import { Prisma, PrismaClient } from '../test/generated/client/client.ts'

const [way, count] = process.argv.slice(2) as [string, string]
const adapter = withUpsertMany(new PrismaPg({ connectionString: process.env.BENCH_URL!, max: 10 }))
const prisma = new PrismaClient({ adapter }).$extends(upsertMany)

const row = (index: number, note: string) => ({
  sku: `sku-${String(index * 7919).padStart(9, '0')}`,
  region: 'south',
  ref: index,
  name: `Product number ${index}`,
  stock: index % 100,
  note: `${note} ${'x'.repeat(40)}`,
})
type Row = ReturnType<typeof row>
const upsert = (data: Row) =>
  prisma.product.upsert({
    where: { sku: data.sku },
    create: data,
    update: data,
    select: { id: true },
  })

const ways: Record<string, (rows: Row[]) => Promise<unknown>> = {
  none: async () => {},
  upsertMany: (rows) => prisma.product.upsertMany({ by: ['sku'], data: rows }),
  parallel: async (rows) => {
    let next = 0
    const worker = async () => {
      while (next < rows.length) await upsert(rows[next++]!)
    }
    await Promise.all(Array.from({ length: 10 }, worker))
  },
  transaction: (rows) => {
    // Older versions of Prisma 7 do not have this option for a list.
    const options: object = { timeout: 600_000 }
    return prisma.$transaction(rows.map(upsert), options)
  },
  raw: (rows) =>
    prisma.$transaction(
      async (tx) => {
        for (let start = 0; start < rows.length; start += 4000) {
          const values = rows
            .slice(start, start + 4000)
            .map(
              (r) =>
                Prisma.sql`(${r.sku}, ${r.region}, ${r.ref}::int, ${r.name}, ${r.stock}::int, ${r.note}, now())`,
            )
          await tx.$executeRaw`
          INSERT INTO products (sku_code, region, ref, name, stock, note, updated_at)
          VALUES ${Prisma.join(values)}
          ON CONFLICT (sku_code) DO UPDATE SET region = EXCLUDED.region, ref = EXCLUDED.ref,
            name = EXCLUDED.name, stock = EXCLUDED.stock, note = EXCLUDED.note, updated_at = EXCLUDED.updated_at`
        }
      },
      { timeout: 600_000 },
    ),
}

// Half of the rows are already there.
await prisma.$executeRaw`TRUNCATE products RESTART IDENTITY`
await prisma.$executeRaw`
  INSERT INTO products (sku_code, region, ref, note, updated_at)
  SELECT 'sku-' || lpad((i * 7919)::text, 9, '0'), 'south', i, 'old', now()
  FROM generate_series(0, ${Number(count) - 1}::int, 2) i`
await prisma.$executeRaw`VACUUM ANALYZE products`
// The first query of a process also loads the query compiler.
await upsert({ ...row(0, 'new'), sku: 'warm up', ref: -1 })
await ways[way]!([{ ...row(0, 'new'), sku: 'warm up', ref: -1 }])

const rows = Array.from({ length: Number(count) }, (_, index) => row(index, 'new'))
const start = performance.now()
await ways[way]!(rows)
const milliseconds = performance.now() - start
const [{ right }] = (await prisma.$queryRaw`
  SELECT count(*)::int AS right FROM products WHERE note LIKE 'new%' AND sku_code <> 'warm up'`) as [
  { right: number },
]
if (way !== 'none' && right !== rows.length) throw new Error(`${way} wrote ${right} rows`)
// In kilobytes, on macOS and on Linux.
console.log(JSON.stringify({ milliseconds, megabytes: process.resourceUsage().maxRSS / 1024 }))
await prisma.$disconnect()
