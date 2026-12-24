// TEST_DATABASE_URL=... node bench/run.ts [rows] [rounds] [ways] [ms of delay each way]
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { loadavg } from 'node:os'
import { promisify } from 'node:util'
import pg from 'pg'

const [
  rows = '1000',
  rounds = '5',
  names = 'none,upsertMany,raw,parallel,transaction',
  delay = '0',
] = process.argv.slice(2)
const ways = names.split(',')
const server = process.env.TEST_DATABASE_URL!
const url = new URL(server)
url.pathname = `/bench_${process.pid}`

async function command(url: string, sql: string) {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  await client.query(sql)
  await client.end()
}

/** Stands between the client and the database, like a network would. */
function pass(from: Socket, to: Socket) {
  from.on('data', (data) => setTimeout(() => to.write(data), Number(delay)))
  from.on('close', () => setTimeout(() => to.destroy(), Number(delay)))
  from.on('error', () => {})
}
const network = createServer({ noDelay: true }, (client) => {
  const database = connect({ host: url.hostname, port: Number(url.port), noDelay: true })
  pass(client, database)
  pass(database, client)
})
const far = new URL(url)
if (Number(delay) > 0) {
  await new Promise<void>((resolve) => network.listen(0, '127.0.0.1', resolve))
  far.host = `127.0.0.1:${(network.address() as AddressInfo).port}`
}

await command(server, `CREATE DATABASE bench_${process.pid}`)
try {
  const schema = await readFile(new URL('../test/generated/schema.sql', import.meta.url), 'utf8')
  await command(url.href, `CREATE EXTENSION citext; ${schema}`)
  const results = new Map(
    ways.map((way) => [way, [] as { milliseconds: number; megabytes: number }[]]),
  )
  console.log(`load before: ${loadavg()[0]!.toFixed(1)}`)
  for (let round = 0; round < Number(rounds); round++) {
    // Another order each time, so that nobody always runs after the same one.
    for (const way of [...ways.slice(round % ways.length), ...ways.slice(0, round % ways.length)]) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [new URL('one.ts', import.meta.url).pathname.replaceAll('%20', ' '), way, rows],
        { env: { ...process.env, BENCH_URL: far.href } },
      )
      results.get(way)!.push(JSON.parse(stdout))
    }
  }
  const show = (list: number[]) => {
    const sorted = list.sort((a, b) => a - b)
    return `${sorted[Math.floor(sorted.length / 2)]!.toFixed(0)} (${sorted[0]!.toFixed(0)} to ${sorted.at(-1)!.toFixed(0)})`
  }
  console.log(`load after: ${loadavg()[0]!.toFixed(1)}`)
  console.table(
    Object.fromEntries(
      [...results].map(([way, list]) => [
        way,
        {
          ms: show(list.map((r) => r.milliseconds)),
          'peak MB': show(list.map((r) => r.megabytes)),
        },
      ]),
    ),
  )
} finally {
  if (network.listening) network.close()
  await command(server, `DROP DATABASE bench_${process.pid} WITH (FORCE)`)
}
