import { defineConfig } from 'prisma/config'

export default defineConfig({
  schema: 'schema.prisma',
  // Prisma asks for it, even to write the SQL without connecting.
  datasource: { url: process.env.TEST_DATABASE_URL ?? 'postgresql://localhost/postgres' },
})
