import { UpsertManyError } from './errors.ts'
import type { Field, Model } from './schema.ts'

export type Row = Record<string, unknown>

/**
 * Checks everything that can be known without the database, and puts the rows in the order of
 * their keys: two calls that write the same rows then wait for each other instead of deadlocking.
 */
export function prepareRows(
  model: Model,
  by: readonly string[],
  data: readonly unknown[],
): Row[][] {
  const keyFields = by.map((name) => model.fields.get(name)!)
  const seen = new Map<string, number>()
  const keyed: { key: string; row: Row }[] = []
  /** Rows that fill the same fields, so that one statement can write them. */
  const groups = new Map<string, Row[]>()

  // Not forEach, which would jump over the holes of a sparse array.
  for (let index = 0; index < data.length; index++) {
    const row = data[index]
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      throw new UpsertManyError('INVALID_ROW', `data[${index}] is not an object`, { rows: [index] })
    }
    const clean = withoutUndefined(row as Row)
    for (const name of Object.keys(clean)) {
      if (!model.fields.has(name)) {
        throw new UpsertManyError(
          'INVALID_ROW',
          `data[${index}] has "${name}", which is not a field of ${model.name} that upsertMany can write`,
          { rows: [index] },
        )
      }
    }
    for (const name of by) {
      if (clean[name] === undefined || clean[name] === null) {
        throw new UpsertManyError(
          'INVALID_ROW',
          `data[${index}] has no value in "${name}", which is part of the key. ` +
            'In a unique key, PostgreSQL treats each null as different from the others, ' +
            'so this row would be inserted again on every call',
          { rows: [index] },
        )
      }
    }
    const key = JSON.stringify(keyFields.map((field) => canonical(field, clean[field.name])))
    const first = seen.get(key)
    if (first !== undefined) {
      throw new UpsertManyError(
        'DUPLICATE_KEY',
        `data[${first}] and data[${index}] have the same ${by.join(' + ')}. ` +
          'Keep only one of them, because upsertMany cannot know which one is right',
        { rows: [first, index] },
      )
    }
    seen.set(key, index)
    keyed.push({ key, row: clean })
  }

  keyed.sort((a, b) => (a.key < b.key ? -1 : 1))
  for (const { row } of keyed) {
    const shape = JSON.stringify(Object.keys(row).sort())
    const group = groups.get(shape)
    if (group) group.push(row)
    else groups.set(shape, [row])
  }
  return [...groups.keys()].sort().map((shape) => groups.get(shape)!)
}

/** The fields that all the rows have, or undefined if they are not the same in every row. */
export function sharedFields(rows: readonly unknown[]): string[] | undefined {
  let shape: string | undefined
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) return undefined
    const current = JSON.stringify(Object.keys(withoutUndefined(row as Row)).sort())
    if (current !== (shape ??= current)) return undefined
  }
  return shape === undefined ? undefined : (JSON.parse(shape) as string[])
}

/** To Prisma, a field with undefined or `Prisma.skip` is the same as one that is not there. */
function withoutUndefined(row: Row): Row {
  const clean: Row = {}
  for (const [name, value] of Object.entries(row)) {
    if (value !== undefined && !isSkip(value)) clean[name] = value
  }
  return clean
}

/** A JSON value can have a property with this name too, but never a function in it. */
function isSkip(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { ifUndefined?: unknown }).ifUndefined === 'function'
  )
}

/**
 * The same text for values that the database would store as the same. It does not have to be
 * perfect: what escapes, such as the letter case of a citext, is seen by the database.
 */
function canonical(field: Field, value: unknown): unknown {
  if (field.isList) {
    const list = Array.isArray(value) ? value : (value as { set?: unknown }).set
    return Array.isArray(list) ? list.map((item) => scalar(field, item)) : String(value)
  }
  return scalar(field, value)
}

function scalar(field: Field, value: unknown): unknown {
  switch (field.type) {
    case 'Float':
      return String(Number(value))
    case 'Decimal':
      return decimal(String(value))
    case 'DateTime': {
      const time = value instanceof Date ? value.getTime() : Date.parse(String(value))
      return Number.isNaN(time) ? String(value) : new Date(time).toISOString()
    }
    case 'Bytes':
      return value instanceof Uint8Array ? Buffer.from(value).toString('hex') : String(value)
    case 'Json':
      return JSON.stringify(value)
    default:
      return field.isUuid ? String(value).toLowerCase() : String(value)
  }
}

/** `1`, `1.0` and `10e-1` are the same number. */
function decimal(text: string): string {
  const match = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text.trim())
  if (!match) return text
  const [, sign, whole = '', fraction = '', exponent = '0'] = match
  const digits = (whole + fraction).replace(/^0+/, '')
  const significant = digits.replace(/0+$/, '')
  if (significant === '') return '0'
  const power = Number(exponent) - fraction.length + (digits.length - significant.length)
  return `${sign === '-' ? '-' : ''}${significant}e${power}`
}
