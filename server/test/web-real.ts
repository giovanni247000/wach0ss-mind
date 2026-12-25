import type { TestContext } from 'node:test';
import type { Client, Nass } from './help.ts';
import { check, installBrowser, page, pause, read, until, type Element } from './web-dom.ts';

// La pagina web nel browser finto, contro il server vero: ogni richiesta parte davvero, e un rifiuto che la prova non aspettava la fa fallire.
// Un file di prove apre la pagina quante volte vuole, con persone e server diversi.

const { document } = page;
const request = globalThis.fetch;
let server: Nass;
let session: { start: (token: string) => void; end: () => void; onend: (message: string) => void } | null = null;

export interface Call {
  method: string;
  path: string;
  status: number;
  body: any;
}
/** Le richieste della pagina, dalla prima; `path` è relativo a /api/v1. */
export const calls: Call[] = [];
/** I rifiuti che la prova si aspetta, per esempio `'DELETE /files/… 403'`. Gli altri la fanno fallire. */
export const expected = new Set<string>();
const unexpected: string[] = [];
/** Per simulare guai: se rende una risposta, o lancia, la richiesta non arriva al server. */
export const network: { intercept: ((method: string, path: string, options: RequestInit) => Response | undefined | void | Promise<Response | undefined | void>) | null } = { intercept: null };
/** Quante letture sono state chieste e non sono ancora arrivate, senza contare quelle trattenute apposta con `network`. */
let coming = 0;
export const isQuiet = (): boolean => coming === 0;

export const text = (): string => read(document.body);
export const shows = (what: string): Promise<boolean> => until(`"${what}"`, () => text().includes(what)) as Promise<boolean>;
export const hides = (what: string): Promise<boolean> => until(`sparisce "${what}"`, () => !text().includes(what)) as Promise<boolean>;
export const byId = (id: string): Element => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`manca #${id}\n${text()}`);
  return element;
};
/** Il messaggio breve in basso; lo toglie, così il prossimo è nuovo. */
export async function toast(what: string): Promise<void> {
  await until(`messaggio "${what}"`, () => byId('messaggi').textContent.includes(what));
  byId('messaggi').replaceChildren();
}
/** Ciò che la pagina ha scritto sul server dall'ultima volta che lo si è chiesto. */
export function writes(): Call[] {
  const all = calls.splice(0).filter((call) => call.method !== 'GET');
  return all;
}

const ready = () => document.querySelector('.shell') !== null && document.querySelector('h1') !== null && !document.querySelector('.skeleton');
/** Va a un indirizzo, aspetta che la pagina abbia finito di leggere, e controlla ciò che deve valere sempre. */
export async function go(hash: string): Promise<void> {
  page.location.hash = hash;
  await pause();
  await until(hash, () => page.location.hash === hash && ready());
  check();
}

/** Apre la pagina con la sessione di una persona, oppure da fuori (`null`): si vede l'accesso, o ciò che l'indirizzo chiede a chi non è ancora entrato. Alla fine della prova la chiude. */
export async function openWeb(t: TestContext, nass: Nass, person: Client | null, hash = '#/file'): Promise<void> {
  server = nass;
  const isFirst = !session;
  if (!session) {
    page.location.value = hash;
    installBrowser(answer);
    ({ session } = await import(new URL('../admin/js/api.js', import.meta.url).href) as { session: NonNullable<typeof session> });
    await import(new URL('../admin/js/main.js', import.meta.url).href);
    await until('la pagina è partita', () => document.querySelector('h1'));
  }
  // Da fuori, la prima volta la pagina è già partita da sé con il suo indirizzo, come nel browser.
  if (person || !isFirst) {
    page.location.value = hash;
    calls.length = unexpected.length = 0;
    expected.clear();
    network.intercept = null;
    if (person) session.start(person.token);
    session.onend('');
  }
  t.after(async () => {
    network.intercept = null;
    session!.end();
    session!.onend('');
    await pause();
    if (unexpected.length) throw new Error(`rifiuti inattesi del server:\n${unexpected.join('\n')}`);
  });
  if (person) await until('dentro', ready);
  else await until('davanti alla porta', () => document.querySelector('.gate form'));
  check();
}

async function answer(path: string, options: RequestInit): Promise<Response> {
  if (/^http/.test(path)) return request(path, options); // il client di help.ts, cioè un'altra persona
  const short = path.replace(/^\/api\/v1/, '');
  const method = options.method ?? 'GET';
  const call: Call = { method, path: short, status: 0, body: typeof options.body === 'string' ? JSON.parse(options.body) : options.body ?? null };
  if (short !== '/live') calls.push(call);
  const given = await network.intercept?.(method, short, options);
  const isRead = method === 'GET' && short !== '/live' && !given;
  if (isRead) coming++;
  const response = given ?? await request(server.base + path, options).finally(() => {
    if (isRead) coming--;
  });
  call.status = response.status;
  const said = `${method} ${short.replace(/[0-9a-z]{26}/g, '…')} ${response.status}`;
  if (!response.ok && !expected.has(said) && response.status !== 401) unexpected.push(`${said} ${await response.clone().text()}`);
  return response;
}
