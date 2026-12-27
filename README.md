# upsertmany

`upsertMany` for Prisma 7 and PostgreSQL: create the rows that are new and update the ones that exist, in few statements, all or nothing.

[![CI](https://github.com/marden-melo/upsertmany/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/upsertmany/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/prisma-extension-upsertmany)](https://www.npmjs.com/package/prisma-extension-upsertmany)

[Português](https://github.com/marden-melo/upsertmany/blob/main/README.pt-BR.md)

```ts
const result = await prisma.product.upsertMany({
  by: ['sku'],
  data: [
    { sku: 'A1', name: 'Coffee', stock: 10 },
    { sku: 'B2', name: 'Sugar', stock: 4 },
  ],
})
// { count: 2, created: 1, updated: 1 }
```

Prisma has `createMany` and `updateMany`, but [no `upsertMany`](https://github.com/prisma/orm/issues/4134). This package adds it to every model, with the types of your schema.

## Set up

```sh
npm install prisma-extension-upsertmany
```

It needs Prisma 7. `npm install prisma` now brings Prisma 8, which is [not supported](#tested-with), so ask for the version: `npm install -D prisma@7`, and `npm install @prisma/client@7 @prisma/adapter-pg@7`.

You already have a client with an adapter. Put `withUpsertMany` around the adapter, and add the extension:

```ts
import { PrismaPg } from '@prisma/adapter-pg'
import { upsertMany, withUpsertMany } from 'prisma-extension-upsertmany'
import { PrismaClient } from './generated/prisma/client'

const adapter = withUpsertMany(new PrismaPg({ connectionString: process.env.DATABASE_URL }))
export const prisma = new PrismaClient({ adapter }).$extends(upsertMany)
```

There is nothing to generate and nothing changes in the database.

## Use

| Option       |                                                                                       |
| ------------ | ------------------------------------------------------------------------------------- |
| `by`         | The fields of a unique key: `@id`, `@unique`, `@@id` or `@@unique`                    |
| `data`       | The rows, as in `createMany`                                                          |
| `createOnly` | Fields that are written when a row is created, and that an existing row keeps         |
| `timeout`    | How long the transaction can take, in milliseconds. There is no limit by default      |
| `maxWait`    | How long to wait for a free connection, in milliseconds. There is no limit by default |

The `timeout` is checked between statements, so it does not interrupt one that is waiting for a lock.

For a key with more than one field, use the names of the fields, and not the name of the key:

```ts
await prisma.stock.upsertMany({
  by: ['shopId', 'sku'],
  data: rows,
  createOnly: ['createdBy'],
})
```

What happens to a row that already exists:

- The fields that you sent are updated. The others stay as they are, and do not go back to the default. Each row can have different fields.
- `@updatedAt` moves, as in any update.
- The primary key never changes, even if you send another one.

It also works inside an interactive transaction:

```ts
await prisma.$transaction(async (tx) => {
  await tx.product.upsertMany({ by: ['sku'], data: products })
  await tx.importLog.create({ data: { finishedAt: new Date() } })
})
```

## What it does not let happen

- **Half of the rows.** All statements of a call are in one transaction. If one fails, nothing of that call stays.
- **A repeated key.** Two rows with the same key are an error before anything is written, with the position of both. Which one is right is something that only you know. If only the database sees that they are the same, as in a `citext` column, everything is undone.
- **A key with null.** To a unique key in PostgreSQL, a null is different from every other null, so the row would be inserted again on each call.
- **A deadlock between two calls.** The rows are written in the order of the key. See the exceptions under [Limits](#limits).
- **A silent surprise.** If Prisma writes a statement that is not exactly the expected one, or if the database does not confirm every row, the call fails and is undone.

Errors of this package are an `UpsertManyError` with a `code`, and with the positions in `rows` when they are about some of the rows. They never have the values in them:

```ts
import { UpsertManyError } from 'prisma-extension-upsertmany'

try {
  await prisma.product.upsertMany({ by: ['sku'], data: rows })
} catch (error) {
  if (error instanceof UpsertManyError && error.code === 'DUPLICATE_KEY') {
    console.log(error.message, error.rows)
  } else throw error
}
```

| `code`              |                                                                              |
| ------------------- | ---------------------------------------------------------------------------- |
| `INVALID_OPTIONS`   | An option is wrong, such as a `by` that is not a unique key                  |
| `INVALID_ROW`       | A row has an unknown field, or no value in the key                           |
| `DUPLICATE_KEY`     | Two rows have the same key                                                   |
| `NO_UNIQUE_INDEX`   | The key is in the schema but not in the database: a migration may be missing |
| `UNSUPPORTED_TABLE` | PostgreSQL can't do it on this table                                         |
| `SETUP`             | `withUpsertMany` is missing, or this is not Prisma 7                         |
| `UNEXPECTED`        | Something was not as expected. Everything was undone. Please open an issue   |

The other errors are the usual ones of Prisma, such as `P2002` when a row conflicts with another unique key.

## How fast

Half of the rows are new and half already exist, in a table with 11 columns and 3 unique keys. The first two columns are with the database on the same computer. The last one adds 2 ms to each trip, which is what a database in the same region can take:

|                                       | 1,000 rows | 10,000 rows | 1,000 rows, 2 ms away |
| ------------------------------------- | ---------: | ----------: | --------------------: |
| `upsertMany`                          |     0.12 s |      0.86 s |                0.13 s |
| `upsert`, 10 at a time                |     0.18 s |      1.28 s |                0.38 s |
| `$transaction([upsert, upsert, ...])` |     0.39 s |      3.43 s |                4.05 s |
| `INSERT ... ON CONFLICT` by hand      |     0.04 s |      0.20 s |                0.06 s |

So it is not magic: near the database, it is about 1.5 times as fast as ten `upsert` at a time, which are not all or nothing. The difference grows with the distance. SQL by hand is 2 to 4 times as fast as `upsertMany`, because Prisma checks and converts each value.

With 10,000 rows, the whole process reached about 350 MB with `upsertMany`, 270 MB with ten at a time, 659 MB with `$transaction([...])` and 183 MB with SQL by hand. Node.js with Prisma and no rows takes 136 MB.

Medians of 5 runs, each in a new process, on December 24, 2026, with Prisma 7.10.1, PostgreSQL 17 in a container and Node.js 24.21, on a Mac with an M4. The delay is simulated. You can run [the script](https://github.com/marden-melo/upsertmany/blob/main/bench/run.ts) on your computer.

## Tested with

- Prisma 7.0.1, 7.3.0, 7.8.0, 7.9.1 and 7.10.1, with `@prisma/adapter-pg` and PostgreSQL 17.
- PostgreSQL 14, 15, 16, 17 and 18, with Prisma 7.10.1.
- Both generators: `prisma-client` in all of these, and `prisma-client-js` with Prisma 7.10.1.
- PgBouncer in transaction mode, with Prisma 7.10.1 and PostgreSQL 17.
- `PrismaNeon` of `@prisma/adapter-neon` 7.10.1 with a database at Neon, on both the direct and pooler connection strings, with Prisma 7.10.1, `prisma-extension-upsertmany` 0.1.1 and Node.js 24.22.1: the example created 2 rows, then updated both, and a transaction that threw left nothing behind. This was a manual test, not CI. `PrismaNeonHttp` can't work, because it has no transactions.

The main test writes random rows with 45 columns of every type that Prisma has for PostgreSQL, once with `upsertMany` and once with the `upsert` of Prisma, row by row, and compares each column of the two tables. Others stop the connection halfway, write the same rows from eight calls at the same time, and put triggers and locks in the way.

**Prisma 8 is not supported.** It has no `@prisma/client` and [no `$extends`](https://github.com/prisma/orm/blob/v8.0.1/docs/architecture%20docs/adrs/ADR%20289%20-%20Prisma%208%20has%20no%20%24extends%20client%20extensions.md), which are what this package is made of.

## When not to use it

- **For a few rows**, `upsert` in a loop is simple and fast enough.
- **For very large imports**, SQL written by hand is faster, and `COPY` into a temporary table usually even more. This package builds all rows in memory and holds the locks until the end. Send a large file in parts, if it does not have to be all or nothing.
- **If you need the rows back**, or something in the update that is not the value that you sent, such as `{ increment: 1 }`.

## Limits

- Only PostgreSQL, and only with a driver adapter. `@prisma/adapter-pg` is the one that CI tests.
- It depends on how Prisma works inside, which can change in any version. That is why it checks each statement and stops when it does not know it. Test before you update Prisma.
- Two calls for the same rows can still deadlock if they use different keys in `by`, or if they have rows with different fields, which go in different statements, or if they write the same key in different ways, such as with upper and lower case in a `citext` column. So can calls for different rows, if they use the same values in another unique key. PostgreSQL then stops one of them, Prisma gives the error `P2034`, nothing of that call stays, and you can run it again.
- `prisma.$transaction([...])`, with an array, does not accept `upsertMany`. Use the one with a function.
- In an interactive transaction, the time limit of that transaction is what counts, and the one of Prisma is 5 seconds by default. Wait for `upsertMany` before starting other queries in the same transaction: if it fails, what ran at the same time can be undone with it.
- Extensions that run each query in a transaction of its own, which some do for row-level security, are refused. Extensions with `query` see a `createMany`, and not an `upsertMany`. They can change the rows, but have to add or remove the same fields in all of them.
- Tables with partitions or rules, unique keys with a condition (`where`) and relations inside `data` are not supported.
- With `@default(autoincrement())`, PostgreSQL takes a number even for the rows that are updated, as in any upsert, so there will be gaps.
- It is an ES module. CommonJS apps can `require` it in the versions of Node.js that Prisma 7 accepts: 20.19, 22.12, 24 or newer ones of each line. On the first ones of the 22 line, Node.js prints a warning that this is experimental.

## How it works

It calls `createMany` with `skipDuplicates`, so Prisma checks and converts every value as it always does. On the way to the database, the adapter replaces the end of the statement, `ON CONFLICT DO NOTHING`, with `ON CONFLICT (key) DO UPDATE SET ... RETURNING ...`. No value is ever put into the text of the SQL. Every other query goes through untouched.

The query log of Prisma shows the statement as Prisma wrote it, with `DO NOTHING`. The log of the database shows the one that ran.

It has no dependencies.

## Other ways

- `upsert` for each row inside `$transaction([...])`: all or nothing, with one or more trips to the database for each row.
- `$executeRaw` with `INSERT ... ON CONFLICT`: the fastest here, and you take care of the names, the types, `@updatedAt`, the size of each statement and the order of the rows.
- Prisma may add an official `upsertMany` one day. If it does, use that one. In Prisma 8, the way to add your own methods is a [collection class](https://github.com/prisma/orm/tree/v8.0.1).

## Contributing

[CONTRIBUTING.md](https://github.com/marden-melo/upsertmany/blob/main/CONTRIBUTING.md) shows where things are. If `upsertMany` leaves a value different from what `upsert` would, please open an issue: that is the bug that matters most here.

## Support

upsertmany is free and will stay free. If it helped you, you can [support it on GitHub Sponsors](https://github.com/sponsors/marden-melo), from any country, or [through Mercado Pago](https://link.mercadopago.com.br/hangup) if you are in Brazil.

## License

[MIT](https://github.com/marden-melo/upsertmany/blob/main/LICENSE)
