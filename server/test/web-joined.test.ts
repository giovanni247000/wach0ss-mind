import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { hashPassword } from '../src/auth/passwords.ts';
import { joinModules } from '../src/web/modules.ts';
import { startNass } from './help.ts';
import { check, fill, installBrowser, page, press, set, until } from './web-dom.ts';

// La pagina è scritta in molti moduli, ma al browser arriva in un file solo, preparato dal server mentre si accende.

const joined = (modules: Record<string, string>): string => joinModules(new Map(Object.entries(modules)), '/a.js');

test('i moduli diventano uno solo: ognuno una volta, dopo quelli che gli servono', () => {
  const code = joined({
    '/a.js': "import { one, two as due } from './sub/b.js';\nimport {\n  Three,\n  list,\n} from './c.js';\nconst hidden = 'a';\nlist.push([one, due(), new Three().name, hidden]);\n",
    '/sub/b.js': "import { list } from '../c.js';\nconst hidden = 'b';\nexport const one = 1;\nexport function two() {\n  return hidden;\n}\nlist.push('b');\n",
    '/c.js': "/** @typedef {import('./a.js').Niente} Niente */\nexport class Three {\n  name = 'tre';\n}\nexport const list = globalThis.seen;\nexport async function* unused() {}\nlist.push('c');\n",
  });
  const seen: unknown[] = [];
  new Function('globalThis', `'use strict';\n${code}`)({ seen });
  assert.deepEqual(seen, ['c', 'b', [1, 'b', 'tre', 'a']]);
  // Le righe di ogni modulo restano quante erano: un errore del browser si ritrova.
  assert.equal(code.slice(code.indexOf('// /a.js')).split('\n').findIndex((line) => line.startsWith('list.push([')), 2 + 6);
});

test('ciò che non si saprebbe unire si dice subito, invece di dare una pagina che non parte', () => {
  const refuses = (modules: Record<string, string>, why: RegExp) => assert.throws(() => joined(modules), why);
  refuses({ '/a.js': "import { b } from './b.js';\n" }, /\/b\.js non esiste/);
  refuses({ '/a.js': "import { b } from './b.js';\n", '/b.js': 'export const c = 1;\n' }, /\/a\.js: \/b\.js non esporta b/);
  refuses({ '/a.js': "import { b } from './b.js';\nexport const a = b;\n", '/b.js': "import { a } from './a.js';\nexport const b = a;\n" }, /\/a\.js dipende da sé stesso/);
  for (const line of ["import './b.js';", "import b from './b.js';", "import * as b from './b.js';", 'export default 1;', 'export let a = 1;', "export { a } from './b.js';"]) refuses({ '/a.js': `${line}\n`, '/b.js': '' }, /non si sa unire/);
});

test('la pagina che arriva al browser è intera: si entra e si apre ogni sezione', async (t) => {
  const nass = await startNass(t);
  nass.user('anna', { role: 'admin', passwordHash: await hashPassword('mare tavolo lampada') });
  const html = await (await fetch(nass.base)).text();
  const [, path] = /<script type="module" src="([^"]+)">/.exec(html)!;
  const folder = mkdtempSync(join(tmpdir(), 'mind-pagina-'));
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(join(folder, 'mind.mjs'), await (await fetch(nass.base + path)).text());

  const { document } = page;
  const request = globalThis.fetch;
  installBrowser((to, options) => request(nass.base + to, options));
  await import(pathToFileURL(join(folder, 'mind.mjs')).href);
  await until('l\'accesso', () => document.getElementById('c-username'));
  fill('Nome utente', 'anna');
  set(document.getElementById('c-password')!, 'mare tavolo lampada');
  press('Accedi');
  const isReady = () => document.querySelector('.shell') !== null && document.querySelector('h1') !== null && !document.querySelector('.skeleton');
  await until('dentro', isReady);
  for (const address of ['calendario', 'musica', 'profilo', 'panoramica', 'utenti', 'classi/file', 'permessi', 'dischi', 'attivita', 'file']) {
    const before = document.title;
    page.location.hash = `#/${address}`;
    await until(address, () => isReady() && document.title !== before);
    check();
  }
  // Chi resta dentro continua a chiedere al server se è tornato, e il processo non finirebbe mai.
  press('Esci', document.getElementById('menu')!);
  await until('fuori', () => document.getElementById('c-username'));
});
