/**
 * The types come from the model that the method is called on. Prisma keeps them under a symbol
 * in each model of the client.
 */
type Types<T> = T extends { [K: symbol]: { types: infer Types } } ? Types : never

type Arguments<T, Operation extends string> =
  Types<T> extends { operations: { [K in Operation]: { args: infer Args } } } ? Args : never

type Scalars<T> = Types<T> extends { payload: { scalars: infer Scalars } } ? keyof Scalars : never

/** A row, as `createMany` takes it. */
export type UpsertManyRow<T> =
  NonNullable<Arguments<T, 'createMany'>> extends { data: infer Data }
    ? Data extends readonly unknown[]
      ? never
      : Data
    : never

type Where<T> = Arguments<T, 'findUnique'> extends { where: infer Where } ? Where : never

type RequiredKeys<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T]

/** Prisma asks for at least one unique key: these are the names of all of them. */
type UniqueNames<W> = W extends unknown ? RequiredKeys<W> : never

type Compound<W, Name> = W extends unknown
  ? Name extends keyof W
    ? keyof NonNullable<W[Name]>
    : never
  : never

type InAnyOrder<Names, Name = Names> = [Names] extends [never]
  ? []
  : Name extends Names
    ? [Name, ...InAnyOrder<Exclude<Names, Name>>]
    : never

type KeyNamed<T, Name> = Name extends Scalars<T> ? [Name] : InAnyOrder<Compound<Where<T>, Name>>

/** The fields of each unique key of the model. */
export type UpsertManyKey<T> = Readonly<KeyNamed<T, UniqueNames<Where<T>>>>

type KeyRequired<Row, Key> = Row & {
  [Name in Extract<keyof Row, Key>]-?: NonNullable<Row[Name]>
}

export interface UpsertManyOptions<T, By extends UpsertManyKey<T>> {
  /** The fields of a unique key. A row that has the same values in them is updated. */
  by: By
  /** One object for each row, as in `createMany`. */
  data: readonly KeyRequired<UpsertManyRow<T>, By[number]>[]
  /** Fields that are written when the row is created, and that an existing row keeps. */
  createOnly?: readonly Exclude<keyof UpsertManyRow<T>, By[number]>[]
  /**
   * How long the transaction can take, in milliseconds. It is checked between statements, so it
   * does not interrupt one that is waiting for a lock. There is no limit by default.
   */
  timeout?: number
  /** How long to wait for a free connection, in milliseconds. There is no limit by default. */
  maxWait?: number
}

export interface UpsertManyResult {
  /** All rows: created and updated. */
  count: number
  created: number
  updated: number
}
