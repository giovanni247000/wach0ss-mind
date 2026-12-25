import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { newId } from '../src/core/ids.ts';
import type { FileJson } from '../src/files/model.ts';
import { readAll, scenario, table } from './file-help.ts';
import { startNass, type Client } from './help.ts';

// Chi vede e chi può fare cosa, sullo stesso archivio per tutte le tabelle: quattro persone, quattro classi, dieci file.

test('ognuno trova i suoi file e quelli condivisi con lui, qualunque filtro usi', async (t) => {
  const { all, classes, people, files, numbers, names } = scenario(await startNass(t));
  // Le colonne: ada (amministra), bea, ciro, dina.
  const rows = table(`
    -                                       1 2 6 7 8 9    1 2 3 4 5 6 7 9    1 2 6 7 8 9 10    1 2 6
    class=doc                               1 2 6          1 2 4 6            1 2 6             1 2 6
    class=per                               -              3 4                10                -
    class=ris                               6 8            -                  6 8               -
    class=niente                            -              -                  -                 -
    class=doc&class=fat                     1 2 6 7 9      1 2 4 6 7 9        1 2 6 7 9 10      1 2 6
    class=doc&class=fat&class_match=all     2              2                  2                 -
    class=doc&class=ris&class_match=all     6              -                  6                 -
    class=doc&class=niente                  1 2 6          1 2 4 6            1 2 6             1 2 6
    class=doc&class=niente&class_match=all  -              -                  -                 -
    unclassified=1                          -              5                  -                 -
    owner=bea                               1 2 3 4 5 6 7  1 2 3 4 5 6 7      1 2 6 7           1 2 6
    owner=bea&class=per                     3 4            3 4                -                 -
    owner=bea&unclassified=1                5              5                  -                 -
    owner=ciro                              8 10           -                  8 10              -
    owner=ada                               -              -                  -                 -
    query=f1                                1              1                  1 10              1
    folder=unplaced                         1 2 6 7 8 9    1 2 3 4 5 6 7 9    1 2 6 7 8 9 10    1 2 6
    folder=root                             -              -                  -                 -`);
  const real: Record<string, string> = { ...classes, niente: newId(), ...Object.fromEntries(Object.entries(people).map(([name, person]) => [name, person.id])) };
  for (const [query, ...cells] of rows) {
    const path = query === '-' ? '/files' : `/files?${query!.replace(/(class|owner)=(\w+)/g, (_, key, name) => `${key}=${real[name]}`)}`;
    for (const [i, person] of all.entries()) assert.equal(numbers(await readAll(person, path, 3)) || '-', cells[i], `${query}, colonna ${i + 1}`);
  }

  const totals = [];
  for (const person of all) {
    const { by_class: byClass, total, unplaced, unclassified, trash } = await person.ok(200, 'GET', '/files/summary');
    const counts = Object.entries(byClass).map(([id, n]) => `${names([id])}${n}`).sort().join(' ');
    totals.push(`${total} ${unplaced} ${unclassified} ${trash}: ${counts}`);
  }
  assert.deepEqual(totals, ['6 6 0 0: doc3 fat3 ris2', '8 8 1 0: doc4 fat3 per2', '7 7 0 0: doc3 fat4 per1 ris2', '3 3 0 0: doc3']);
  assert.equal(files.length, 11);
});

test('un file si apre solo a chi lo vede, con le classi e i permessi che quella persona può conoscere', async (t) => {
  const { all, files, names } = scenario(await startNass(t));
  // M = può modificare, E = può eliminare, poi le classi che vede.
  const rows = table(`
    1   ME doc      ME doc      ME doc      -- doc
    2   ME doc,fat  M- doc,fat  M- doc,fat  -- doc
    3   ME per      ME per      404         404
    4   ME per,doc  ME per,doc  404         404
    5   ME          ME          404         404
    6   ME ris,doc  -- doc      -- ris,doc  -- doc
    7   ME fat      M- fat      M- fat      404
    8   ME ris      404         -- ris      404
    9   ME fat      -- fat      M- fat      404
    10  ME per,fat  404         M- per,fat  404`);
  const nowhere = await all[1]!.get(`/files/${newId()}`);
  assert.equal(nowhere.status, 404);
  for (const [n, ...cells] of rows) {
    for (const [i, person] of all.entries()) {
      const { status, body } = await person.get<FileJson>(`/files/${files[Number(n)]}`);
      const cell = status === 200 ? `${body.can.edit ? 'M' : '-'}${body.can.delete ? 'E' : '-'} ${names(body.class_ids)}`.trim() : String(status);
      assert.equal(cell, cells[i], `f${n}, colonna ${i + 1}`);
      if (status === 404) assert.deepEqual(body, nowhere.body);
    }
  }
});

test('cambiare le classi: chi può mettere, chi può togliere, chi può nascondere', async (t) => {
  const nass = await startNass(t);
  const { people, files, ids, names } = scenario(nass);
  const rows = table(`
    bea   1   doc,per      200
    bea   1   doc,fat      200
    bea   1   doc,ris      422 validation
    bea   1   -            422 class_required
    bea   2   doc          403 forbidden
    bea   7   doc          403 forbidden
    bea   2   doc,fat,per  403 forbidden
    bea   4   per          200
    bea   4   doc          200
    bea   3   per,doc      200
    bea   3   fat          200
    bea   5   per          200
    bea   5   doc          200
    bea   6   doc          403 forbidden
    bea   8   doc          404 not_found
    ciro  1   doc,fat      200
    ciro  1   fat          200
    ciro  1   per          403 forbidden
    ciro  1   doc,per      403 forbidden
    ciro  2   doc          403 forbidden
    ciro  7   doc          403 forbidden
    ciro  4   doc          404 not_found
    ciro  8   doc          403 forbidden
    ciro  10  per          403 forbidden
    ciro  10  fat          200
    dina  1   doc,per      403 forbidden
    dina  9   per          404 not_found
    dina  3   per          404 not_found
    ada   3   doc          200
    ada   5   doc,per      200
    ada   6   doc          200
    ada   1   -            422 class_required`);
  for (const [name, n, list, outcome] of rows) {
    const person = people[name as keyof typeof people];
    const id = files[Number(n)]!;
    const before = nass.ctx.db.all('SELECT * FROM file_classes WHERE file_id = ? ORDER BY position', id);
    const wanted = list === '-' ? '' : list!;
    const { status, body } = await person.patch(`/files/${id}`, { class_ids: ids(wanted) });
    const label = `${name} mette f${n} in ${list}`;
    assert.equal(status === 200 ? '200' : `${status} ${body.error.code}`, outcome, `${label}: ${JSON.stringify(body)}`);
    const after = nass.ctx.db.all<{ class_id: string }>('SELECT * FROM file_classes WHERE file_id = ? ORDER BY position', id);
    if (status === 200) {
      assert.equal(names(after.map((row) => row.class_id)), wanted, label);
      assert.equal(names(body.class_ids), wanted, label);
      // Ogni riga parte dallo stesso archivio.
      nass.ctx.db.run('DELETE FROM file_classes WHERE file_id = ?', id);
      for (const row of before) nass.ctx.db.run('INSERT INTO file_classes VALUES (?, ?, ?)', row['file_id'], row['class_id'], row['position']);
    } else assert.deepEqual(after, before, label);
  }
});

test('nel cestino ognuno trova solo ciò che avrebbe potuto eliminare', async (t) => {
  const { all, people, files, numbers } = scenario(await startNass(t));
  for (const id of files.slice(1)) await people.ada.ok(204, 'DELETE', `/files/${id}`);
  // L = legge e ripristina, P = può anche eliminare per sempre.
  const rows = table(`
    1   LP  LP   L    404
    2   LP  404  404  404
    3   LP  LP   404  404
    4   LP  LP   404  404
    5   LP  LP   404  404
    6   LP  404  404  404
    7   LP  404  404  404
    8   LP  404  404  404
    9   LP  404  404  404
    10  LP  404  404  404`);
  const nowhere = await people.bea.get(`/files/${newId()}`);
  for (const [i, person] of all.entries()) {
    const seen = rows.filter((row) => row[i + 1] !== '404').map((row) => row[0]!);
    assert.equal(numbers(await readAll(person, '/trash', 2)), seen.join(' '), `cestino, colonna ${i + 1}`);
    assert.equal((await person.ok(200, 'GET', '/files/summary')).trash, seen.length);
    assert.equal((await readAll(person, '/files')).length, 0);
  }
  for (const [n, ...cells] of rows) {
    const id = files[Number(n)]!;
    for (const [i, person] of all.entries()) {
      const label = `f${n}, colonna ${i + 1}`;
      const { status, body } = await person.get<FileJson>(`/files/${id}`);
      if (cells[i] === '404') {
        assert.deepEqual([status, body], [404, nowhere.body], label);
        for (const [method, path] of [['POST', `/files/${id}/restore`], ['DELETE', `/trash/${id}`]] as const) assert.deepEqual((await person.send(method, path)).body, nowhere.body, label);
      } else {
        assert.equal(status, 200, label);
        assert.deepEqual(body.can, { edit: false, delete: cells[i] === 'LP' }, label);
        if (cells[i] === 'L') assert.equal((await person.delete(`/trash/${id}`)).status, 403, label);
      }
      // Finché è nel cestino non si modifica, non si sistema e non si elimina un'altra volta: per nessuno.
      for (const [method, path, data] of [
        ['PATCH', `/files/${id}`, { name: 'altro.pdf' }], ['PUT', `/files/${id}/placement`, { folder_id: null }], ['DELETE', `/files/${id}/placement`, undefined], ['DELETE', `/files/${id}`, undefined],
      ] as const) assert.deepEqual((await person.send(method, path, data)).body, nowhere.body, `${label}, ${method} ${path}`);
    }
  }
});

test('un file che non si può vedere risponde in tutto come uno che non esiste', async (t) => {
  const { people: { bea, dina }, files, classes } = scenario(await startNass(t));
  const [hidden, missing] = [files[8]!, newId()];
  const folder = (await bea.ok(201, 'POST', '/folders', { name: 'Casa', parent_id: null })).id;
  const both = async (person: Client, method: string, path: (id: string) => string, body?: (id: string) => unknown): Promise<void> => {
    const [a, b] = [await person.send(method, path(hidden), body?.(hidden)), await person.send(method, path(missing), body?.(missing))];
    assert.equal(a.status, b.status, `${method} ${path('…')}`);
    assert.equal(JSON.stringify(a.body).replaceAll(hidden, 'ID'), JSON.stringify(b.body).replaceAll(missing, 'ID'), `${method} ${path('…')}`);
  };
  for (const person of [bea, dina]) {
    await both(person, 'GET', (id) => `/files/${id}`);
    await both(person, 'GET', (id) => `/files/${id}/placements`);
    await both(person, 'PATCH', (id) => `/files/${id}`, () => ({ name: 'x.pdf' }));
    await both(person, 'PATCH', (id) => `/files/${id}`, () => ({ class_ids: [classes['doc']] }));
    await both(person, 'PUT', (id) => `/files/${id}/placement`, () => ({ folder_id: null }));
    await both(person, 'DELETE', (id) => `/files/${id}/placement`);
    await both(person, 'DELETE', (id) => `/files/${id}`);
    await both(person, 'POST', (id) => `/files/${id}/restore`);
    await both(person, 'DELETE', (id) => `/trash/${id}`);
    for (const op of ['move', 'unplace', 'classify', 'trash', 'restore', 'purge']) {
      await both(person, 'POST', () => '/files/batch', (id) => ({ op, ids: [id], folder_id: person === bea ? folder : null, class_ids: [classes['doc']] }));
    }
  }
  // Lo stesso per una classe nascosta: in un elenco, in un filtro e in una modifica.
  const [secret, nothing] = [classes['ris']!, newId()];
  for (const path of [(id: string) => `/files?class=${id}`, (id: string) => `/files?class=${classes['doc']}&class=${id}&class_match=all`]) {
    assert.deepEqual((await bea.get(path(secret))).body, (await bea.get(path(nothing))).body);
  }
  assert.deepEqual((await bea.patch(`/files/${files[1]}`, { class_ids: [secret] })).body, (await bea.patch(`/files/${files[1]}`, { class_ids: [nothing] })).body);
});
