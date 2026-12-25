# Contributing

Thanks for helping. Issues and pull requests are welcome in English or Portuguese.

- Did `upsertMany` leave a value different from what `upsert` would? Open an issue with the model and one row that shows it. That is the most useful report for this project.
- For a small fix, open the pull request directly. For a new option or a change in behavior, open an issue first.

## Set up

You need Node.js 22.18 or newer, [pnpm](https://pnpm.io/installation) and a PostgreSQL where the tests can create databases. Each test file creates its own and deletes it at the end.

```sh
git clone https://github.com/YOUR-NAME/upsertmany
cd upsertmany
pnpm install
docker run -d --name upsertmany-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:55439:5432 postgres:17-alpine
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:55439/postgres
pnpm run check
```

`pnpm run check` generates the Prisma clients and runs the types, the lint and the tests, the same as CI. After that, `pnpm run test` is enough until `test/schema.prisma` changes.

To test behind PgBouncer in transaction mode, publish its port too when you create the PostgreSQL container, with `-p 127.0.0.1:56439:6432`, and then:

```sh
docker run -d --name upsertmany-pgbouncer --network container:upsertmany-pg -v "$PWD/test/pgbouncer.ini:/pgbouncer.ini:ro" \
  alpine:3.23 sh -c 'apk add --no-cache pgbouncer && exec pgbouncer /pgbouncer.ini'
TEST_POOLER_URL=postgresql://postgres:postgres@127.0.0.1:56439/postgres pnpm run test
```

To test with another version of Prisma:

```sh
pnpm add -D prisma@7.3.0 @prisma/client@7.3.0 @prisma/adapter-pg@7.3.0
pnpm run generate && pnpm run test
```

## Where things are

| File             | What it does                                                                  |
| ---------------- | ----------------------------------------------------------------------------- |
| `src/index.ts`   | The extension: checks the options, opens the transaction and sends the rows   |
| `src/rows.ts`    | Checks the rows, finds repeated keys, sorts and groups                        |
| `src/adapter.ts` | Stands between Prisma and the database, and changes and counts the statements |
| `src/sql.ts`     | Recognizes the `INSERT` of Prisma and writes the end of it                    |
| `src/schema.ts`  | Reads names, unique keys and `@updatedAt` from the Prisma schema              |
| `src/types.ts`   | The types of the options, taken from the model                                |
| `bench/run.ts`   | The measurements of the README                                                |

## Rules that keep it trustworthy

- **`upsert` is the reference.** `test/differential.test.ts` compares the two, column by column. A new type goes into `test/random-row.ts`.
- **When in doubt, fail and undo.** What is not recognized is an error, and never a guess.
- **Prisma converts the values.** This package never does.
- **No values in messages.** Only names and positions.
- upsertmany has no runtime dependencies and should stay that way.

## Pull requests

- One change per pull request.
- Fixing a bug? Add a test that fails without your fix.
