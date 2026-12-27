import { z } from "zod";

export type I<T extends z.ZodType> = z.infer<T>;
type Split<S extends string> = S extends `${infer H} ${infer T}`
  ? readonly [H, ...Split<T>]
  : readonly [S];
export const {
  object: obj,
  array: arr,
  enum: en,
  literal: lit,
  union: uni,
  discriminatedUnion: dUni,
} = z;
export const s = z.string(),
  s1 = s.min(1),
  n = z.number(),
  nni = n.int().nonnegative(),
  pi = n.int().positive(),
  rec = z.record(s, z.unknown()),
  s1A = z.array(s1);
export const trim = (m: number) => s.trim().min(1).max(m);
export const sMax = (m: number) => s1.max(m);
const BASE = {
  s,
  s1,
  b: z.boolean(),
  n,
  nn: n.nonnegative(),
  nni,
  pi,
  rec,
  email: s.email(),
  sA: z.array(s),
  s1A,
  page: s1.max(1000),
  msg: s1.max(500),
  slug: s1.max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  url: s.url().max(2048),
  kbMode: z.enum(["docs", "code", "hybrid"]),
  qaMode: z.enum(["claude-agent-sdk", "extractive-fallback"]),
} as const;
type Base = typeof BASE;
type Tok<T extends string> = T extends keyof Base
  ? Base[T]
  : T extends `${"n" | "d" | "t"}${number}`
    ? z.ZodString
    : never;
type Atom<E extends string> = E extends `${infer K}:${infer T}~?`
  ? { [P in K]: z.ZodOptional<z.ZodNullable<Tok<T>>> }
  : E extends `${infer K}:${infer T}?`
    ? { [P in K]: z.ZodOptional<Tok<T>> }
    : E extends `${infer K}:${infer T}~`
      ? { [P in K]: z.ZodNullable<Tok<T>> }
      : E extends `${infer K}:${infer T}`
        ? { [P in K]: Tok<T> }
        : unknown;
type Parse<S extends string, A = unknown> = S extends `${infer H} ${infer R}`
  ? Parse<R, A & Atom<H>>
  : A & Atom<S>;
type Shape<S extends string, X extends z.ZodRawShape> = {
  [K in keyof (Parse<S> & X)]: (Parse<S> & X)[K];
};
const ps = (spec: string) =>
  Object.fromEntries(
    spec
      .split(" ")
      .filter(Boolean)
      .map((e) => {
        const [k, r] = e.split(":") as [string, string];
        const [, t, m] = /^(.*?)(~\?|~|\?)$/.exec(r) ?? ["", r, ""];
        const v: z.ZodType =
          t! in BASE
            ? BASE[t as keyof Base]
            : t![0] === "n"
              ? s1.max(+t!.slice(1))
              : t![0] === "d"
                ? s.max(+t!.slice(1))
                : trim(+t!.slice(1));
        return [
          k,
          m === "~?"
            ? v.nullable().optional()
            : m === "?"
              ? v.optional()
              : m === "~"
                ? v.nullable()
                : v,
        ];
      }),
  );
export const E = <const S extends string>(ks: S) => {
  const v = ks.split(" ") as unknown as Split<S>;
  return [
    v,
    z.enum(v as unknown as [string, ...string[]]),
  ] as unknown as readonly [
    Split<S>,
    z.ZodEnum<{ [K in Split<S>[number]]: K }>,
  ];
};
export const ew = <const S extends string>(ks: S) => E(ks)[1];
export const o = <
  const S extends string,
  X extends z.ZodRawShape = Record<never, never>,
>(
  spec: S,
  x?: X,
) => z.object({ ...ps(spec), ...x }) as unknown as z.ZodObject<Shape<S, X>>;
export const lo = <
  const S extends string,
  X extends z.ZodRawShape = Record<never, never>,
>(
  spec: S,
  x?: X,
) =>
  z.looseObject({ ...ps(spec), ...x }) as unknown as z.ZodObject<
    Shape<S, X>,
    z.core.$loose
  >;
export const wrap = <const K extends string, T extends z.ZodType>(k: K, t: T) =>
  obj({ [k]: arr(t) } as Record<K, z.ZodArray<T>>);
