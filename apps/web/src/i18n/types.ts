/** Translation catalogue typing.
 *
 * English is the source of truth: each English namespace is a const object,
 * and its German counterpart must have exactly the same keys (TypeScript's
 * excess-property check rejects extras, the mapped type rejects gaps).
 */
export type Translation<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : Translation<T[K]>;
};
