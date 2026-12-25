export type UpsertManyErrorCode =
  /** The options are wrong, such as a `by` that is not a unique key. */
  | 'INVALID_OPTIONS'
  /** A row is wrong: an unknown field, or a key that is missing or null. */
  | 'INVALID_ROW'
  /** Two rows have the same key. */
  | 'DUPLICATE_KEY'
  /** The database has no unique index for `by`. */
  | 'NO_UNIQUE_INDEX'
  /** PostgreSQL can't do it on this table, such as one with partitions or rules. */
  | 'UNSUPPORTED_TABLE'
  /** The client was not set up for `upsertMany`, or is not one that it supports. */
  | 'SETUP'
  /** Something did not happen as expected, so everything was undone. */
  | 'UNEXPECTED'

/** Whenever this is thrown, the call has written nothing. */
export class UpsertManyError extends Error {
  readonly code: UpsertManyErrorCode
  /** Positions in `data`, when the error is about some rows. */
  readonly rows: readonly number[]

  constructor(
    code: UpsertManyErrorCode,
    message: string,
    options: { rows?: readonly number[]; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'UpsertManyError'
    this.code = code
    this.rows = options.rows ?? []
  }
}
