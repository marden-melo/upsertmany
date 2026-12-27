# Changelog

## Unreleased

- An extension can write to another table during the call when that table has a column with the name of the one being written. The call failed with `UNEXPECTED`.

## 0.1.1

- An error of a trigger is no longer reported as `DUPLICATE_KEY`, `NO_UNIQUE_INDEX` or `UNSUPPORTED_TABLE` because of its code.
- A model with a field that has both `@updatedAt` and `@ignore` works. Every call failed.
- An adapter without transactions, such as `PrismaNeonHttp`, gives the error `SETUP`, which says what to use instead.
- An extension can read the same table during the call with a query that starts with `WITH`.
- Tested behind PgBouncer in transaction mode.

## 0.1.0

First version.

- `upsertMany({ by, data, createOnly })` in every model of a Prisma 7 client with PostgreSQL.
- All or nothing, also inside an interactive transaction.
- Counts what was created and what was updated.
