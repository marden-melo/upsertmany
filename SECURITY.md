# Security

Please report vulnerabilities in private, through [Report a vulnerability](https://github.com/marden-melo/upsertmany/security/advisories/new), and not in a public issue.

Fixes go into the latest version.

upsertmany changes the end of the `INSERT` that Prisma writes. The names of tables and columns in it come from your Prisma schema and are quoted. Values are always sent as parameters, by Prisma, and never become part of the SQL. The messages of its own errors have names of fields and positions of rows, and not values. An error of the database or of Prisma can have values, and is passed on as it is.

It makes no network calls of its own and has no dependencies.
