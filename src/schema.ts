export interface Field {
  name: string
  column: string
  type: string
  isList: boolean
  isUuid: boolean
  isUpdatedAt: boolean
  /** The database fills it, and may not let anyone else do it. */
  isGenerated: boolean
}

export interface Model {
  name: string
  table: string
  schema: string | undefined
  /** Without relations, which have no column. */
  fields: Map<string, Field>
  /** The primary key first, if there is one. */
  uniques: string[][]
  primaryKey: string[]
}

const cache = new Map<string, Map<string, Model>>()

export function modelsOf(schema: string): Map<string, Model> {
  let models = cache.get(schema)
  if (!models) cache.set(schema, (models = parse(schema)))
  return models
}

const NAME = String.raw`[\p{L}\p{N}_-]+`
const BLOCK = new RegExp(String.raw`^[ \t]*(\w+)[ \t]+(${NAME})[ \t]*\{`, 'gmu')
const FIELD = new RegExp(
  String.raw`^(${NAME})\s+(${NAME}(?:\(\d*\))?)(\[\]|\?)?(?:\s|@|$)(.*)$`,
  'u',
)

function parse(source: string): Map<string, Model> {
  const { text, strings } = simplify(source)
  const blocks = [...text.matchAll(BLOCK)].map((match) => ({
    kind: match[1]!,
    name: match[2]!,
    lines: bodyFrom(text, match.index + match[0].length).split('\n'),
  }))
  const relations = new Set(
    blocks.filter(({ kind }) => kind === 'model' || kind === 'view').map(({ name }) => name),
  )
  const models = new Map<string, Model>()
  for (const { kind, name, lines } of blocks) {
    if (kind === 'model') models.set(name, parseModel(name, lines, relations, strings))
  }
  return models
}

function parseModel(
  name: string,
  lines: string[],
  relations: Set<string>,
  strings: string[],
): Model {
  const model: Model = {
    name,
    table: name,
    schema: undefined,
    fields: new Map(),
    uniques: [],
    primaryKey: [],
  }
  const text = (args: string | undefined) => {
    const index = /"(\d+)"/.exec(args ?? '')?.[1]
    return index === undefined ? undefined : strings[Number(index)]
  }
  for (const line of lines.map((line) => line.trim())) {
    if (line.startsWith('@@')) {
      const table = text(attribute(line, '@@map'))
      if (table !== undefined) model.table = table
      const schema = text(attribute(line, '@@schema'))
      if (schema !== undefined) model.schema = schema
      const id = attribute(line, '@@id')
      if (id !== undefined) model.primaryKey = fieldList(id)
      const unique = attribute(line, '@@unique')
      if (unique !== undefined && !isPartial(unique)) model.uniques.push(fieldList(unique))
      continue
    }
    const match = FIELD.exec(line)
    if (!match) continue
    const [, field, type, modifier] = match as unknown as [string, string, string, string?]
    // A relation can be to a model, and never has a column.
    if (relations.has(type)) continue
    const attributes = line.slice(field.length)
    model.fields.set(field, {
      name: field,
      column: text(attribute(attributes, '@map')) ?? field,
      type,
      isList: modifier === '[]',
      isUuid: attribute(attributes, '@db.Uuid') !== undefined,
      // Prisma does not write a field with @ignore, not even this one.
      isUpdatedAt:
        attribute(attributes, '@updatedAt') !== undefined &&
        attribute(attributes, '@ignore') === undefined,
      isGenerated: /\bdbgenerated\b/.test(attribute(attributes, '@default') ?? ''),
    })
    if (attribute(attributes, '@id') !== undefined) model.primaryKey = [field]
    const unique = attribute(attributes, '@unique')
    if (unique !== undefined && !isPartial(unique)) model.uniques.push([field])
  }
  if (model.primaryKey.length > 0) model.uniques.unshift(model.primaryKey)
  return model
}

/** What is inside the parentheses, '' without them, or undefined without the attribute. */
function attribute(text: string, name: string): string | undefined {
  const match = new RegExp(String.raw`(?<!@)${name.replace('.', '\\.')}(?![\w.])\s*(\()?`).exec(
    text,
  )
  if (!match) return undefined
  return match[1] ? bodyFrom(text, match.index + match[0].length) : ''
}

/** A unique index with a condition can't be used as a key. */
function isPartial(args: string): boolean {
  return /\bwhere\s*:/.test(args)
}

/** `[a, b(sort: Desc)]` is a and b. */
function fieldList(args: string): string[] {
  let list = bodyFrom(args, args.indexOf('[') + 1)
  // From the inside out, because there can be parentheses inside parentheses.
  while (list.includes('(')) {
    const shorter = list.replace(/\([^()]*\)/g, '')
    if (shorter === list) break
    list = shorter
  }
  return list
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
}

/** From here to where the bracket that is open closes. */
function bodyFrom(text: string, start: number): string {
  let depth = 1
  for (let i = start; i < text.length; i++) {
    if ('([{'.includes(text[i]!)) depth++
    else if (')]}'.includes(text[i]!) && --depth === 0) return text.slice(start, i)
  }
  return text.slice(start)
}

/**
 * Takes out what could be mistaken for something else: comments, the content of strings, which
 * become numbers, and line breaks inside parentheses.
 */
function simplify(source: string): { text: string; strings: string[] } {
  const strings: string[] = []
  let depth = 0
  const text = source.replace(/"(?:[^"\\]|\\.)*"|\/\/.*|\/\*[\s\S]*?\*\/|[()]|\r?\n/g, (token) => {
    if (token.startsWith('"')) return `"${strings.push(unquote(token)) - 1}"`
    if (token === '(') depth++
    else if (token === ')') depth--
    else if (token.endsWith('\n')) return depth > 0 ? ' ' : '\n'
    else return ' '
    return token
  })
  return { text, strings }
}

function unquote(literal: string): string {
  try {
    return JSON.parse(literal) as string
  } catch {
    return literal.slice(1, -1)
  }
}
