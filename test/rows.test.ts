import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareRows } from '../src/rows.ts'
import { modelsOf } from '../src/schema.ts'
import { Prisma } from './generated/client/client.ts'

const model = modelsOf(`model M {
  id Int @id
  text String
  uuid String @db.Uuid
  float Float
  decimal Decimal
  moment DateTime
  bytes Bytes
  big BigInt
  bool Boolean
  json Json
  texts String[]
}`).get('M')!

const areSame = (field: string, a: unknown, b: unknown) => {
  try {
    prepareRows(model, [field], [{ [field]: a }, { [field]: b }])
    return false
  } catch {
    return true
  }
}

test('different keys are never taken for the same', () => {
  const decimal = (text: string) => new Prisma.Decimal(text)
  const different: [string, unknown, unknown][] = [
    ['text', 'a', 'A'],
    ['text', 'a', 'a '],
    ['text', '1', '1.0'],
    ['text', 'é', 'e\u0301'],
    ['text', 'null', 'undefined'],
    ['float', 0.1, 0.1 + Number.EPSILON],
    ['float', 1e21, 1e22],
    ['float', 1, -1],
    ['decimal', '0.1', '0.01'],
    ['decimal', '10', '1'],
    ['decimal', '-1', '1'],
    ['decimal', '12345678901234567890.1', '12345678901234567890.2'],
    ['decimal', decimal('1e30'), decimal('1e31')],
    ['moment', new Date(0), new Date(1)],
    ['moment', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00-03:00'],
    ['bytes', Uint8Array.from([1, 2]), Uint8Array.from([12])],
    ['bytes', Uint8Array.from([]), Uint8Array.from([0])],
    ['big', 9007199254740993n, 9007199254740992n],
    ['bool', true, false],
    ['texts', ['a,b'], ['a', 'b']],
    ['texts', [], ['']],
  ]
  for (const [field, a, b] of different)
    assert.equal(areSame(field, a, b), false, `${field} ${a} ${b}`)
  // The parts of a key do not run into each other.
  prepareRows(
    model,
    ['text', 'id'],
    [
      { text: 'a","1', id: 1 },
      { text: 'a', id: 11 },
    ],
  )
})

test('the same key written in other ways', () => {
  const same: [string, unknown, unknown][] = [
    ['uuid', 'ABCDEF00-0000-4000-8000-000000000000', 'abcdef00-0000-4000-8000-000000000000'],
    ['float', 0, -0],
    ['decimal', '1.50', new Prisma.Decimal('1.5')],
    ['decimal', 100, '1e2'],
    ['decimal', '-0.00', 0],
    ['decimal', '+.5', '0.5'],
    ['moment', new Date(0), '1970-01-01T01:00:00+01:00'],
    ['bytes', Uint8Array.from([1, 2]), Buffer.from([1, 2])],
    ['big', 5, 5n],
    ['texts', ['a'], { set: ['a'] }],
  ]
  for (const [field, a, b] of same) assert.equal(areSame(field, a, b), true, `${field} ${a} ${b}`)
})

test('the order depends only on the rows', () => {
  const rows = Array.from({ length: 200 }, (_, id) => (id % 3 ? { id, text: 'x' } : { id }))
  const expected = prepareRows(model, ['id'], rows)
  assert.deepEqual(prepareRows(model, ['id'], rows.toReversed()), expected)
  assert.deepEqual(
    expected.map(([first]) => Object.keys(first!)),
    [['id', 'text'], ['id']],
  )
})
