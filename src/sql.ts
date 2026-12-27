export interface Target {
  schema: string | undefined
  table: string
  /** Columns of the unique key. */
  key: string[]
  /** Columns to update when the row already exists. */
  update: string[]
  /** The column to use when there is nothing to update. */
  unchanged: string
}

const IDENTIFIER = '"(?:[^"]|"")*"'
const HEAD = new RegExp(
  `^INSERT INTO (?:(${IDENTIFIER})\\.)?(${IDENTIFIER}) \\((${IDENTIFIER}(?:, ?${IDENTIFIER})*)\\) VALUES \\(`,
)
// Prisma can be set up to add a comment at the end of each statement.
const TAIL = /\) ON CONFLICT DO NOTHING(\s*(?:\/\*(?:[^*]|\*(?!\/))*\*\/)?\s*)$/

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
const unquote = (name: string) => name.slice(1, -1).replaceAll('""', '"')

/**
 * Whether the statement writes to the table, in any way that Prisma may write it. One that starts
 * with WITH can also only read, and then it has none of the words that insert.
 */
export function insertsInto(sql: string, table: string): boolean {
  // In a plain INSERT the table is known, and the same name can also be a column of another one.
  const into = HEAD.exec(sql)?.[2]
  if (into !== undefined) return unquote(into) === table
  return (
    /^\s*(?:INSERT|MERGE|COPY|WITH\b[^]*\b(?:INSERT|MERGE))\b/i.test(sql) &&
    sql.includes(quote(table))
  )
}

/**
 * Prisma wrote the whole statement, and only the end of it changes. Returns undefined if it is
 * not exactly the statement that is expected.
 */
export function toUpsert(sql: string, target: Target): string | undefined {
  const head = HEAD.exec(sql)
  const tail = TAIL.exec(sql)
  if (!head || !tail) return undefined
  const [, schema, table, columns] = head as unknown as [string, string | undefined, string, string]
  if (unquote(table) !== target.table) return undefined
  if (target.schema !== undefined && (!schema || unquote(schema) !== target.schema))
    return undefined
  const written = new Set(columns.match(new RegExp(IDENTIFIER, 'g'))!.map(unquote))
  if (![...target.key, ...target.update].every((column) => written.has(column))) return undefined

  const assignments = target.update.map((column) => `${quote(column)} = EXCLUDED.${quote(column)}`)
  if (assignments.length === 0) {
    // Nothing changes, but DO NOTHING would not return the row, and it could not be counted.
    const column = quote(target.unchanged)
    assignments.push(`${column} = ${table}.${column}`)
  }
  const returned = target.key.map((column) => `${table}.${quote(column)}::text`)
  return (
    sql.slice(0, tail.index) +
    `) ON CONFLICT (${target.key.map(quote).join(', ')}) DO UPDATE SET ${assignments.join(', ')}` +
    // A row that was just inserted has never been locked or updated, so its xmax is zero.
    ` RETURNING (${table}.xmax = 0), ${returned.join(', ')}` +
    tail[1]!
  )
}
