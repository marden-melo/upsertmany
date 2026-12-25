import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelsOf } from '../src/schema.ts'

const model = (body: string, others = '') => modelsOf(`${others}\nmodel M {\n${body}\n}`).get('M')!
const columns = (body: string, others?: string) =>
  Object.fromEntries(
    [...model(body, others).fields.values()].map(({ name, column }) => [name, column]),
  )

test('names of columns, tables and schemas', () => {
  const { table, schema } = model(String.raw`
    id Int @id
    @@map("we\"ird // name }")
    @@schema("other")`)
  assert.deepEqual([table, schema], ['we"ird // name }', 'other'])
  assert.deepEqual(
    columns(`
      a Int @id @map("A a")
      b Int @map(name: "B")@unique
      c String @default("@map(\\"no\\")")
      d String @default(dbgenerated("x('@map')")) @map("D") // @map("no")
      e String /* @map("no") */
      f_ção Int`),
    { a: 'A a', b: 'B', c: 'c', d: 'D', e: 'e', f_ção: 'f_ção' },
  )
})

test('unique keys', () => {
  const { uniques, primaryKey } = model(`
    a Int
    b Int @unique
    c Int @unique(map: "x", sort: Desc)
    d Int @unique(where: { a: 1 })
    e Int @db.Integer
    // f Int @unique
    /// g Int @unique
    @@id([a, b(sort: Desc)], name: "k", map: "@@unique([a])")
    @@unique(fields: [c, e(ops: raw("x, y"))], name: "z")
    @@unique([d, e], where: { status: { in: ["a", "b"] } })
    @@unique([
      e,
      a
    ])
    @@index([c, b])
    @@fulltext([a])`)
  assert.deepEqual(primaryKey, ['a', 'b'])
  assert.deepEqual(uniques, [['a', 'b'], ['b'], ['c'], ['c', 'e'], ['e', 'a']])
})

test('only what Prisma can write is a field', () => {
  const others = `
    enum Color { RED }
    model Other { id Int @id }
    view Seen { id Int @unique }`
  assert.deepEqual(
    columns(
      `
      id Int @id
      color Color[]
      other Other? @relation(fields: [otherId], references: [id])
      otherId Int?
      seen Seen[]
      at DateTime @updatedAt
      shape Unsupported("circle")?`,
      others,
    ),
    { id: 'id', color: 'color', otherId: 'otherId', at: 'at' },
  )
})

test('types and @updatedAt', () => {
  const { fields } = model(`
    id String @id @db.Uuid
    updatedAt DateTime @default(now()) @updatedAt
    other DateTime @default(now()) // @updatedAt
    seenAt DateTime? @updatedAt @ignore // Prisma does not write it
    list Decimal[] @db.Decimal(10, 2)`)
  assert.deepEqual(fields.get('list'), {
    name: 'list',
    column: 'list',
    type: 'Decimal',
    isList: true,
    isUuid: false,
    isUpdatedAt: false,
    isGenerated: false,
  })
  assert.equal(fields.get('id')!.isUuid, true)
  assert.equal(fields.get('updatedAt')!.isUpdatedAt, true)
  assert.equal(fields.get('other')!.isUpdatedAt, false)
  assert.equal(fields.get('seenAt')!.isUpdatedAt, false)
})

test('Windows line breaks and more than one model', () => {
  const models = modelsOf(
    'model A {\r\n  id Int @id\r\n}\r\n\r\nmodel B {\r\n  id Int @id @map("x")\r\n}\r\n',
  )
  assert.deepEqual([...models.keys()], ['A', 'B'])
  assert.equal(models.get('B')!.fields.get('id')!.column, 'x')
})
