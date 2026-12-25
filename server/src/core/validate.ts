import { ApiError, invalid } from './errors.ts';
import { isId } from './ids.ts';

// Validazione dei corpi JSON. Ogni controllo restituisce il valore pulito o lancia un messaggio per l'utente.

class Problem extends Error {}
const fail = (message: string): never => {
  throw new Problem(message);
};

export interface Check<T> {
  (value: unknown): T;
  optional?: true;
}
export type Infer<C> = C extends Check<infer T> ? T : never;

type Shape = Record<string, Check<any>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: S[K] extends { optional: true } ? K : never }[keyof S];
type Output<S extends Shape> = { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> };

export const str = (o: { min?: number; max?: number; trim?: boolean; pattern?: RegExp; message?: string } = {}): Check<string> => (value) => {
  if (typeof value !== 'string') return fail('Serve un testo.');
  const text = (o.trim === false ? value : value.trim()).normalize('NFC');
  if (text.length < (o.min ?? 0)) return fail(o.message ?? (text.length === 0 ? 'Campo obbligatorio.' : `Almeno ${o.min} caratteri.`));
  if (text.length > (o.max ?? 500)) return fail(`Al massimo ${o.max ?? 500} caratteri.`);
  if (o.pattern && !o.pattern.test(text)) return fail(o.message ?? 'Formato non valido.');
  return text;
};

export const id: Check<string> = (value) => (isId(value) ? value : fail('Identificativo non valido.'));

export const int = (o: { min?: number; max?: number } = {}): Check<number> => (value) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return fail('Serve un numero intero.');
  if (value < (o.min ?? Number.MIN_SAFE_INTEGER)) return fail(`Il minimo è ${o.min}.`);
  if (value > (o.max ?? Number.MAX_SAFE_INTEGER)) return fail(`Il massimo è ${o.max}.`);
  return value;
};

/** Istante in millisecondi, tra il 1900 e il 2200. */
export const instant: Check<number> = int({ min: -2208988800000, max: 7258118400000 });

export const bool: Check<boolean> = (value) => (typeof value === 'boolean' ? value : fail('Serve vero o falso.'));

export const oneOf = <const T extends readonly string[]>(...values: T): Check<T[number]> => (value) =>
  values.includes(value as string) ? (value as T[number]) : fail(`Valori ammessi: ${values.join(', ')}.`);

export const color: Check<string> = (value) =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : fail('Il colore va scritto come #RRGGBB.');

export const list = <T>(item: Check<T>, o: { min?: number; max?: number; unique?: boolean } = {}): Check<T[]> => (value) => {
  if (!Array.isArray(value)) return fail('Serve un elenco.');
  if (value.length < (o.min ?? 0)) return fail(`Almeno ${o.min} elementi.`);
  if (value.length > (o.max ?? 500)) return fail(`Al massimo ${o.max ?? 500} elementi.`);
  const out = value.map((v) => item(v));
  return o.unique === false ? out : [...new Set(out)];
};

export const nullable = <T>(check: Check<T>): Check<T | null> => (value) => (value === null ? null : check(value));

export const optional = <T>(check: Check<T>): Check<T> & { optional: true } =>
  Object.assign((value: unknown) => check(value), { optional: true as const });

/** Oggetto con campi noti; quelli sconosciuti si ignorano. Gli errori si raccolgono campo per campo. */
export function object<S extends Shape>(shape: S): Check<Output<S>> {
  return (value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('Serve un oggetto.');
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const fields: Record<string, string> = {};
    for (const [key, check] of Object.entries(shape)) {
      const present = Object.hasOwn(source, key) && source[key] !== undefined;
      if (!present) {
        if (!check.optional) fields[key] = 'Campo obbligatorio.';
        continue;
      }
      try {
        out[key] = check(source[key]);
      } catch (error) {
        if (error instanceof Problem) fields[key] = error.message;
        else if (error instanceof ApiError && error.code === 'validation') {
          for (const [k, m] of Object.entries((error.details['fields'] ?? {}) as Record<string, string>)) fields[`${key}.${k}`] = m;
        } else throw error;
      }
    }
    if (Object.keys(fields).length) throw invalid(fields);
    return out as Output<S>;
  };
}

/** Applica un controllo fuori da un oggetto (parametri nell'indirizzo). */
export function check<T>(name: string, rule: Check<T>, value: unknown): T {
  try {
    return rule(value);
  } catch (error) {
    if (error instanceof Problem) throw invalid({ [name]: error.message });
    throw error;
  }
}

export function queryInt(query: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = query.get(name);
  if (raw === null || raw === '') return fallback;
  return check(name, int({ min, max }), /^-?\d+$/.test(raw) ? Number(raw) : NaN);
}
