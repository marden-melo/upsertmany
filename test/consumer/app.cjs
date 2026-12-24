// An app that installed the package from npm, and that still uses CommonJS.
const { PrismaPg } = require('@prisma/adapter-pg')
const { upsertMany, withUpsertMany } = require('prisma-extension-upsertmany')
const { PrismaClient } = require('./generated')

async function main() {
  const adapter = withUpsertMany(new PrismaPg({ connectionString: process.env.DATABASE_URL }))
  const prisma = new PrismaClient({ adapter }).$extends(upsertMany)
  const upsert = (skus) =>
    prisma.product.upsertMany({ by: ['sku'], data: skus.map((sku) => ({ sku, stock: 1 })) })
  await prisma.product.deleteMany()
  const results = [await upsert(['a']), await upsert(['a', 'b'])]
  await prisma.$disconnect()
  const { upsertMany: imported } = await import('prisma-extension-upsertmany')
  if (imported !== upsertMany) throw new Error('import and require are not the same module')
  const [first, second] = results.map(({ created, updated }) => `${created}+${updated}`)
  if (first !== '1+0' || second !== '1+1') throw new Error(`wrong counts: ${first} ${second}`)
  console.log(`ok on Node.js ${process.version}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
