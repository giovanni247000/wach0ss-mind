import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landscape, pdf, song } from '../server/scripts/contenuti.ts';

// Usa un server appena installato come lo userebbe l'app: lo configura, carica foto, video, musica e un PDF, e guarda che cosa ne ha fatto.
// Lo chiama prova-installazione.sh.
//
//   node prova-uso.ts configura CODICE CARTELLA    la prima volta; nella cartella ci sono altri file da caricare
//   node prova-uso.ts ritrova CARTELLA             dopo un aggiornamento, un riavvio o un ripristino: c'è ancora tutto?
//   node prova-uso.ts pagina                       la pagina web si apre, e l'aiutante che monta i dischi risponde

const BASE = process.env['NASS_PROVA'] ?? 'https://127.0.0.1:8443';
// Il certificato l'ha fatto il server: l'app ne controlla l'impronta, qui basta che risponda.
process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0';
process.removeAllListeners('warning');

const ME = { username: 'prova', password: 'quattro parole a caso' };
const DEVICE = { name: 'Prova', platform: 'script' };

interface Kept {
  name: string;
  id: string;
  sha256: string;
}

let token = '';

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const isRaw = body instanceof Uint8Array;
  const response = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(isRaw || body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: isRaw ? (body as unknown as BodyInit) : JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response;
}
const json = async (method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<any> => (await call(method, path, body, headers)).json();
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function check(isTrue: boolean, what: string): void {
  if (!isTrue) throw new Error(what);
}

/** Le dimensioni scritte in un JPEG. */
function size(jpeg: Uint8Array): [width: number, height: number] {
  const view = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  check(view.getUint16(0) === 0xffd8, "l'anteprima non è un JPEG");
  for (let at = 2; at < jpeg.length; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint16(at);
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) return [view.getUint16(at + 7), view.getUint16(at + 5)];
  }
  throw new Error("nell'anteprima mancano le dimensioni");
}

async function upload(name: string, bytes: Uint8Array, classId: string): Promise<Kept> {
  const started = await json('POST', '/uploads', { client_ref: randomUUID(), name, size: bytes.length, modified_at: Date.now(), class_ids: [classId], folder_id: null });
  // A metà, come quando cade la rete, e poi il resto.
  const half = Math.floor(bytes.length / 2);
  const headers = { 'Content-Type': 'application/octet-stream' };
  await call('PATCH', `/uploads/${started.id}`, bytes.subarray(0, half), { ...headers, 'Upload-Offset': '0' });
  const done = await json('PATCH', `/uploads/${started.id}`, bytes.subarray(half), { ...headers, 'Upload-Offset': String(half) });
  check(done.file?.sha256 === digest(bytes), `${name}: il server ha registrato altri byte`);
  return { name, id: done.file.id, sha256: done.file.sha256 };
}

/** Anteprime e dati: è ciò che dipende dai programmi installati con apt, che ogni distribuzione ha in una versione sua. */
async function look({ name, id }: Kept): Promise<void> {
  const facts: string[] = [];
  const isSound = /\.(ogg|opus|wav|mp3|m4a)$/.test(name);
  if (!isSound) {
    for (const [which, most] of [['small', 320], ['large', 1280]] as const) {
      const [width, height] = size(new Uint8Array(await (await call('GET', `/files/${id}/thumbnail?size=${which}`)).arrayBuffer()));
      check(Math.max(width, height) <= most && Math.min(width, height) > 0, `${name}: anteprima di ${width}×${height}`);
      facts.push(`${width}×${height}`);
    }
  }
  // Le analisi si fanno dopo il caricamento, una alla volta.
  let file = await json('GET', `/files/${id}`);
  for (let i = 0; i < 60 && !file.media && !/\.(pdf|txt)$/.test(name); i++) {
    await new Promise((done) => setTimeout(done, 500));
    file = await json('GET', `/files/${id}`);
  }
  if (isSound) {
    check(file.media?.duration > 1, `${name}: manca la durata`);
    check(file.media.title === 'Prova di ascolto', `${name}: il titolo è «${file.media.title}»`);
    facts.push(`${file.media.duration.toFixed(1)} s, «${file.media.title}» di ${file.media.artist}`);
  }
  if (/\.(ogg|opus)$/.test(name)) {
    // iOS non li legge: il server li converte. Se non ha finito risponde 503, e si riprova.
    let played: Response | null = null;
    for (let i = 0; i < 10 && !played; i++) played = await call('GET', `/files/${id}/content?playable=1`).catch(() => null);
    check(!!played && /mp4|m4a|aac/.test(played.headers.get('content-type') ?? ''), `${name}: non è stato convertito`);
    facts.push(`convertito in ${played!.headers.get('content-type')}`);
  }
  if (/\.(heic|jpg|png|mp4)$/.test(name)) {
    check(file.media?.width > 0, `${name}: mancano le dimensioni`);
    facts.push(`originale ${file.media.width}×${file.media.height}`);
  }
  console.log(`  ${name.padEnd(24)} ${facts.join(', ')}`);
}

async function setUp(code: string, folder: string): Promise<void> {
  const first = await json('POST', '/setup', { setup_code: code, server_name: 'Prova', display_name: 'Prova', ...ME, starter_classes: true, device: DEVICE });
  token = first.token;
  const { features } = (await json('GET', '/bootstrap')).server;
  check(features.thumbnails && features.media && features.transcode, `al server manca qualcosa: ${JSON.stringify(features)}`);
  const classes: { id: string; name: string }[] = (await json('GET', '/admin/classes')).items;
  const classId = classes.find(({ name }) => name === 'Foto')!.id;

  const files: [string, Uint8Array][] = [
    ['Alba.png', landscape(2, ['#2C5F8A', '#F2B880', '#2F5D50'])],
    ['Contratto.pdf', pdf('Contratto', ['Tra le parti si conviene quanto segue.'])],
    ['Accordi.wav', song({ title: 'Prova di ascolto', artist: 'Mind', album: 'Prove', track: 1 }, [[60, 64, 67], [57, 60, 64]], 4)],
    ...readdirSync(folder).filter((name) => name !== 'caricati.json').map((name): [string, Uint8Array] => [name, readFileSync(join(folder, name))]),
  ];
  const kept: Kept[] = [];
  for (const [name, bytes] of files) kept.push(await upload(name, bytes, classId));
  for (const one of kept) await look(one);
  writeFileSync(join(folder, 'caricati.json'), JSON.stringify(kept));
  console.log(`Caricati ${kept.length} file.`);
}

async function findAgain(folder: string): Promise<void> {
  token = (await json('POST', '/auth/login', { ...ME, device: DEVICE })).token;
  const kept: Kept[] = JSON.parse(readFileSync(join(folder, 'caricati.json'), 'utf8'));
  for (const { name, id, sha256 } of kept) {
    const file = await json('GET', `/files/${id}`);
    check(file.name === name && file.sha256 === sha256, `${name} non è più lui`);
    check(digest(new Uint8Array(await (await call('GET', `/files/${id}/content`)).arrayBuffer())) === sha256, `${name}: il contenuto è cambiato`);
  }
  await look(kept[0]!);
  console.log(`Ci sono ancora tutti i ${kept.length} file, con gli stessi byte.`);
}

async function openPage(): Promise<void> {
  const html = await (await fetch(BASE)).text();
  const parts = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(([, path]) => path!);
  check(parts.length >= 3, `alla pagina manca qualcosa: ${html}`);
  for (const path of parts) {
    const response = await fetch(BASE + path);
    check(response.ok && (await response.arrayBuffer()).byteLength > 1000, `${path}: ${response.status}`);
  }
  token = (await json('POST', '/auth/login', { ...ME, device: DEVICE })).token;
  const pulse = await json('GET', '/admin/disks/pulse');
  check(pulse.available, `la pagina «Dischi» non funziona: ${pulse.reason}`);
  const { disks } = await json('GET', '/admin/disks');
  console.log(`La pagina si apre, e vede ${disks.length} dischi.`);
}

const [action, ...rest] = process.argv.slice(2);
if (action === 'configura') await setUp(rest[0]!, rest[1]!);
else if (action === 'ritrova') await findAgain(rest[0]!);
else if (action === 'pagina') await openPage();
else throw new Error('Si usa così: configura CODICE CARTELLA, ritrova CARTELLA, oppure pagina');
