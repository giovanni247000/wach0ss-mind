import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { newId } from '../src/core/ids.ts';
import { fileSortKey, nameKey, searchKey, splitExt } from '../src/core/names.ts';
import { changeFiles } from '../src/files/changes.ts';
import type { FolderJson } from '../src/files/folders.ts';
import type { FileJson } from '../src/files/model.ts';
import type { SyncPage } from '../src/files/sync.ts';
import type { Client, Nass, Reply } from './help.ts';

// Aiuti per le prove su file, cartelle, cestino e sincronizzazione.

/** Numeri casuali ripetibili: con lo stesso seme la prova fa le stesse cose. */
export class Random {
  #state: number;

  constructor(seed: number) {
    this.#state = seed >>> 0;
  }

  /** Da 0 compreso a 1 escluso (mulberry32). */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(max: number): number { return Math.floor(this.next() * max); }
  chance(probability: number): boolean { return this.next() < probability; }
  pick<T>(items: readonly T[]): T { return items[this.int(items.length)]!; }
  some<T>(items: readonly T[], probability = 0.5): T[] { return items.filter(() => this.chance(probability)); }
  shuffle<T>(items: readonly T[]): T[] { return items.map((item) => [this.next(), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item); }
}

/** Come `nass.file`, ma senza contenuto sul disco, e con id e cartella scelti dalla prova. `folder: null` è la radice; assente, "Da sistemare". */
export function addFile(nass: Nass, owner: string, name: string, classes: string[] = [], extra: { id?: string; folder?: string | null; user?: string } = {}): string {
  const { ctx } = nass;
  const id = extra.id ?? newId();
  const now = ctx.now();
  changeFiles(ctx, null, [id], () => {
    ctx.db.run(
      `INSERT INTO files (id, name, name_key, sort_key, ext, mime, kind, size, sha256, object, owner_id, created_at, modified_at, updated_at, search, media_state)
       VALUES (?, ?, ?, ?, ?, 'text/plain', 'document', 1, '', ?, ?, ?, ?, ?, ?, 'done')`,
      id, name, nameKey(name), fileSortKey(name), splitExt(name).ext.toLowerCase(), newId(), owner, now, now, now, searchKey(name),
    );
    classes.forEach((classId, i) => ctx.db.run('INSERT INTO file_classes VALUES (?, ?, ?)', id, classId, i));
    if (extra.folder !== undefined) ctx.db.run('INSERT INTO placements VALUES (?, ?, ?, ?)', extra.user ?? owner, id, extra.folder, now);
  });
  return id;
}

/** Carica un testo con le rotte vere, in un pezzo solo. Restituisce l'ultima risposta, che può anche essere un rifiuto. */
export async function sendText(client: Client, wish: Record<string, unknown>, text: string): Promise<Reply> {
  const opened = await client.post('/uploads', { client_ref: randomUUID(), size: text.length, ...wish });
  if (opened.status !== 201 || !text) return opened;
  const response = await client.fetch(`/uploads/${opened.body.id}`, { method: 'PATCH', body: text, headers: { 'Upload-Offset': '0', 'Content-Type': 'application/octet-stream' } });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

/** Manda metà del corpo, fa succedere qualcosa, poi manda il resto. Restituisce lo stato della risposta. */
export const sendSlowly = (nass: Nass, person: Client, method: string, path: string, body: object, meanwhile: () => void): Promise<number> => new Promise((resolve, reject) => {
  const text = JSON.stringify(body);
  const req = request(`${nass.base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${person.token}`, 'content-length': Buffer.byteLength(text) } }, (res) => (res.resume(), resolve(res.statusCode!)));
  req.on('error', reject);
  req.write(text.slice(0, 5), () => setTimeout(() => (meanwhile(), req.end(text.slice(5))), 40));
});

/** Di un cursore il telefono sa solo questo: è ASCII e non supera i 300 caratteri. */
const CURSOR = /^[\w-]{1,300}$/;

/** Un telefono che tiene una copia dell'elenco e la aggiorna solo con la sincronizzazione, come fa l'app File. */
export class Phone {
  readonly client: Client;
  readonly files = new Map<string, FileJson>();
  readonly folders = new Map<string, FolderJson>();
  cursor: string | null = null;
  /** Quante volte ha dovuto ricominciare da capo. */
  resets = 0;

  constructor(client: Client) {
    this.client = client;
  }

  /** Chiede novità finché ce ne sono. Restituisce le risposte. */
  async sync(limit = 500): Promise<SyncPage[]> {
    const pages: SyncPage[] = [];
    do {
      const page = await this.client.ok<SyncPage>(200, 'GET', `/sync/files?limit=${limit}${this.cursor ? `&cursor=${this.cursor}` : ''}`);
      pages.push(page);
      assert.ok(pages.length < 5000, 'la sincronizzazione non finisce mai');
      if (page.reset) {
        this.resets++;
        this.files.clear();
        this.folders.clear();
      }
      assert.ok(page.files.upserted.length + page.folders.upserted.length + page.files.deleted.length + page.folders.deleted.length <= limit, 'più elementi del limite');
      assert.match(page.cursor, CURSOR);
      // L'ordine del contratto: cartelle, file, eliminazioni.
      for (const folder of page.folders.upserted) this.folders.set(folder.id, folder);
      for (const file of page.files.upserted) this.files.set(file.id, file);
      for (const id of page.files.deleted) this.files.delete(id);
      for (const id of page.folders.deleted) this.folders.delete(id);
      this.cursor = page.cursor;
    } while (pages.at(-1)!.more);
    return pages;
  }
}

/** Tutte le pagine di un elenco, una dopo l'altra. */
export async function readAll(client: Client, path: string, limit = 200): Promise<FileJson[]> {
  const items: FileJson[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: FileJson[]; next_cursor: string | null } = await client.ok(
      200, 'GET', `${path}${path.includes('?') ? '&' : '?'}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`,
    );
    assert.ok(page.items.length <= limit);
    items.push(...page.items);
    cursor = page.next_cursor;
    if (cursor !== null) assert.match(cursor, CURSOR);
  } while (cursor);
  return items;
}

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
export const sorted = <T extends { id: string }>(items: Iterable<T>): T[] => [...items].sort(byId);

/** In ogni posto dell'albero i nomi mostrati dall'app File sono tutti diversi, cartelle comprese. */
export function assertUniqueNames(files: Iterable<FileJson>, folders: Iterable<FolderJson>, label: string): void {
  const taken = new Map<string, string>();
  const put = (place: string, name: string, id: string): void => {
    const key = `${place}/${nameKey(name)}`;
    assert.equal(taken.get(key), undefined, `${label}: "${name}" c'è due volte in "${place}" (${taken.get(key)} e ${id})`);
    taken.set(key, id);
  };
  for (const folder of folders) put(folder.parent_id ?? 'radice', folder.name, folder.id);
  for (const file of files) put(file.placed ? (file.folder_id ?? 'radice') : 'da sistemare', file.fs_name, file.id);
}

/** Le persone, le classi e i file delle tabelle di prova sui permessi. Ada amministra; con `ada bea ciro dina` si leggono le colonne da sinistra a destra. */
export function scenario(nass: Nass) {
  const [ada, bea, ciro, dina] = [nass.user('ada', { role: 'admin' }), nass.user('bea'), nass.user('ciro'), nass.user('dina')];
  const doc = nass.klass('files', 'Documenti', { [bea.id]: 'vaoo', [ciro.id]: 'va**', [dina.id]: 'v---' });
  const fat = nass.klass('files', 'Fatture', { [bea.id]: 'vao-', [ciro.id]: 'va*-' });
  const ris = nass.klass('files', 'Riservati', { [ciro.id]: 'va--' });
  const per = nass.klass('files', 'Personale', { [bea.id]: 'vaoo', [ciro.id]: 'va**', [dina.id]: 'vaoo' }, { scope: 'personal' });
  const make = (owner: Client, n: number, ...classes: string[]): string => nass.file(owner.id, `f${n}.pdf`, classes);
  // Il primo elemento è vuoto: così `files[1]` è f1.
  const files = [
    '', make(bea, 1, doc), make(bea, 2, doc, fat), make(bea, 3, per), make(bea, 4, per, doc), make(bea, 5), make(bea, 6, ris, doc), make(bea, 7, fat),
    make(ciro, 8, ris), make(dina, 9, fat), make(ciro, 10, per, fat),
  ];
  const classes: Record<string, string> = { doc, fat, ris, per };
  return {
    people: { ada, bea, ciro, dina }, all: [ada, bea, ciro, dina], classes, files,
    /** "doc,fat" → id delle classi. */
    ids: (names: string): string[] => names.split(',').filter(Boolean).map((name) => classes[name]!),
    /** Id delle classi → "doc,fat". */
    names: (ids: string[]): string => ids.map((id) => Object.keys(classes).find((name) => classes[name] === id) ?? id).join(),
    /** Elenco di file → "1 2 10". */
    numbers: (items: { id: string }[]): string => items.map((item) => files.indexOf(item.id)).sort((a, b) => a - b).join(' '),
  };
}

/** Una tabella scritta a mano: una riga per linea, le colonne separate da almeno due spazi. */
export const table = (text: string): string[][] => text.trim().split('\n').map((line) => line.trim().split(/ {2,}/));
