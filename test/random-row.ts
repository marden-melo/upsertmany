import { Prisma } from './generated/client/client.ts'

/** Always the same numbers for the same seed, so a failure can be repeated. */
export function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// prettier-ignore
const texts = [
  '', ' ', '  pad  ', 'NULL', 'null', "O'Brien; DROP TABLE x;--", 'a"b\\c', '\\x41', '{a,b}', '{"a","b"}',
  'line\nnew\ttab\r', 'ação çãõ é', '👩‍👩‍👧 🇧🇷', '\u2028\u2029', '$1 $2 ?', '%s %', 'e\u0301', '\u0001\u001f\u007f',
  '日本語', 'x'.repeat(500), 'true', '0', '-0', ') ON CONFLICT DO NOTHING', '/* */ --',
]
// prettier-ignore
const floats = [0, -0, 1, -1, 0.1, 0.1 + 0.2, 1e-300, 1e308, 5e-324, 123456789.12345679, 1 / 3, -2.5e-7, 1e21]
const reals = [0, 1, -1, 0.5, 3.4028234663852886e38, 1.401298464324817e-45, 0.1, 16777217, 1 / 3]
// prettier-ignore
const decimals = [
  '0', '1', '-1', '0.0000000001', '12345678901234567890.0123456789', '-99999999999999999999.9999999999',
  '1e-10', '100', '0.10',
].map((text) => new Prisma.Decimal(text))
// prettier-ignore
const dates = [
  '1970-01-01T00:00:00.000Z', '0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', '1969-12-31T23:59:59.999Z',
  '2018-11-04T02:30:00.123Z', '2024-02-29T12:00:00.001Z', '2026-12-23T23:59:59.500Z', '1899-12-30T03:06:28.000Z',
].map((text) => new Date(text))
const json: Prisma.InputJsonValue[] = [
  {},
  [],
  'str',
  0,
  false,
  { b: 1, a: 2 },
  { a: null },
  [null, [1, [2]]],
  { n: 1e21, f: 0.1, neg: -0.5 },
  { s: 'O\'B "q" \\ \n 👩‍👩‍👧 \u2028' },
  { '': 1, 'k k': { $x: '{a}' } },
  'null',
  '"',
]
const bytes = [[], [0], [0, 255, 92, 39, 34], Array.from({ length: 256 }, (_, i) => i)].map(
  (list) => Uint8Array.from(list),
)

/** A row with values that tend to break conversions. The same key has other values per version. */
export function randomRow(index: number, version: number) {
  const next = random(index * 31 + version * 7919)
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!
  const maybe = <T>(list: readonly T[]) => (next() < 0.35 ? null : pick(list))
  const some = <T>(list: readonly T[]) =>
    Array.from({ length: Math.floor(next() * 4) }, () => pick(list))
  const uuid = (suffix: number) =>
    `${index.toString(16).padStart(8, '0')}-0000-4000-8000-${(version * 10 + suffix).toString(16).padStart(12, '0')}`
  return {
    id: uuid(0),
    tenant: index % 7,
    code: `sku ${index}`,
    order: Math.floor(next() * 1000) - 500,
    text: pick(texts),
    textN: maybe(texts),
    varchar: pick(texts).slice(0, 20),
    char: pick(['abc', '', "a'b", 'çãõ', '      ']),
    bool: next() < 0.5,
    boolN: maybe([true, false]),
    small: pick([-32768, 32767, 0]),
    int: pick([-2147483648, 2147483647, 0]),
    big: pick([-9223372036854775808n, 9223372036854775807n, 0n, 9007199254740993n]),
    bigN: maybe([9007199254740993n, -1n]),
    float: pick(floats),
    real: pick(reals),
    dec: pick(decimals),
    decN: maybe(decimals),
    money: new Prisma.Decimal(pick(['0', '1.23', '-9999.99', '92233720368547.58'])),
    ts: pick(dates),
    tsN: maybe(dates),
    tstz: pick(dates),
    ts0: pick(dates.filter((date) => date.getUTCFullYear() < 9999)),
    date: pick(dates),
    time: new Date(`1970-01-01T${pick(['00:00:00.000', '23:59:59.999', '12:34:56.789'])}Z`),
    json: next() < 0.05 ? Prisma.JsonNull : pick(json),
    jsonN: pick([Prisma.DbNull, Prisma.JsonNull, pick(json)]),
    jsonText: pick(json),
    bytes: pick(bytes),
    bytesN: maybe(bytes),
    status: pick(['ACTIVE', 'PAUSED'] as const),
    statusN: maybe(['ACTIVE', 'PAUSED'] as const),
    uuid: uuid(1),
    inet: pick(['127.0.0.1', '10.0.0.0/8', '::1', '2001:db8::ff00:42:8329']),
    xml: maybe(['<a/>', '<a b="1">é &amp; x</a>']),
    tags: some(texts),
    ints: some([1, -1, 2147483647]),
    bigs: some([9007199254740993n, 0n]),
    floats: some(floats),
    bools: some([true, false]),
    decs: some(decimals),
    dates: some(dates),
    jsons: some(json),
    statuses: some(['ACTIVE', 'PAUSED'] as const),
    blobs: some(bytes),
  }
}
