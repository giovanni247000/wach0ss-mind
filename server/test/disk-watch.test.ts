import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { isGone, watchDisk, type Mount } from '../src/disks.ts';
import { startNass } from './help.ts';

// Il disco con i file di Mind si stacca mentre il server lavora: se ne deve accorgere, dirlo e fermarsi. Con un disco vero lo prova .github/prova-dischi.ts.

/** Una /sys in miniatura. `make` crea un dispositivo, `pull` lo strappa via. */
function miniature(t: TestContext): { sys: string; make: (path: string, number: string, over?: string[]) => void; pull: (path: string) => void } {
  const sys = realpathSync(mkdtempSync(join(tmpdir(), 'nass-sys-')));
  t.after(() => rmSync(sys, { recursive: true, force: true }));
  mkdirSync(join(sys, 'dev/block'), { recursive: true });
  return {
    sys,
    make(path, number, over = []) {
      const node = join(sys, 'devices', path);
      mkdirSync(join(node, 'slaves'), { recursive: true });
      for (const one of over) symlinkSync(join(sys, 'devices', one), join(node, 'slaves', one.split('/').at(-1)!));
      symlinkSync(node, join(sys, 'dev/block', number));
    },
    pull: (path) => rmSync(join(sys, 'devices', path), { recursive: true }),
  };
}

const on = (device: string): Mount => ({ point: '/mnt/disco', type: 'ext4', source: '/dev/non-qui', device, isReadOnly: false });

test('quando il disco si stacca il server lo sa, e lo sa una volta sola', async (t) => {
  const { sys, make, pull } = miniature(t);
  make('usb1/sda/sda1', '8:1');
  make('usb2/sdb/sdb1', '8:17');
  make('virtual/dm-0', '254:0', ['usb1/sda/sda1']);
  make('virtual/md0', '9:0', ['usb1/sda/sda1', 'usb2/sdb/sdb1']);
  const told: string[] = [];
  const watch = (name: string, mount: Mount | null): (() => void) => watchDisk('/mnt/disco/nass/nass.db', () => told.push(name), { every: 10, sys, mount });
  const stops = [watch('diretto', on('8:1')), watch('cifrato', on('254:0')), watch('raid', on('9:0')), watch('altro', on('8:17')), watch('di rete', on('0:52')), watch('ignoto', null)];
  t.after(() => stops.forEach((stop) => stop()));
  const tired = watch('smesso', on('8:1'));
  await pause(50);
  assert.deepEqual(told, []);
  tired();
  pull('usb1/sda');
  await pause(80);
  assert.deepEqual(told.sort(), ['cifrato', 'diretto'], 'un RAID va avanti anche con un disco in meno');
});

test('un disco appena strappato risulta ancora collegato, ma non c\'è più', (t) => {
  const { sys, make, pull } = miniature(t);
  make('usb1/sda/sda1', '8:1');
  make('mmc/mmcblk0/mmcblk0p2', '179:2');
  const system: Mount = { ...on('179:2'), point: '/', source: '/dev/root' };
  const gone = (path: string, mount: Mount | null): boolean => isGone(path, { sys, mount });
  assert.deepEqual([gone('/mnt/disco/copia', on('8:1')), gone('/srv/copia', system)], [false, false]);
  pull('usb1/sda');
  assert.equal(gone('/mnt/disco/copia', on('8:1')), true);
  assert.equal(gone('/mnt/disco/copia', system), true, 'intanto il sistema lo ha scollegato, e lì è rimasta una cartella vuota');
  assert.deepEqual([gone('/mnt/rete/copia', { ...on('0:52'), source: '//nas/copie' }), gone('/mnt/disco/copia', null)], [false, false], 'non si può sapere');
});

test('chi guarda la pagina sa perché il server si ferma, e l\'app non se ne accorge', async (t) => {
  const nass = await startNass(t);
  const bea = nass.user('bea');
  const abort = new AbortController();
  const response = await bea.fetch('/live', { signal: abort.signal });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  assert.equal((await reader.read()).value, ': ciao\n\n');
  nass.ctx.live.leave('disk');
  // `topics` e `origin` ci sono anche qui: l'app li cerca in ogni segnale.
  assert.equal((await reader.read()).value, 'event: away\ndata: {"topics":[],"origin":null,"away":"disk"}\n\n');
  abort.abort();
});
