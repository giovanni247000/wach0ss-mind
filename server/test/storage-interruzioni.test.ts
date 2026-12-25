import { strict as assert } from 'node:assert';
import { existsSync, readdirSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { Helper } from '../src/storage/helper.ts';
import { takeHand, type Hand } from '../src/storage/hands.ts';
import { work, type Tools } from '../src/storage/job.ts';
import { hasOrder, readProgress } from '../src/storage/memory.ts';
import type { Storage } from '../src/storage/protocol.ts';
import { fakeComputer, type FakeComputer } from './storage-help.ts';
import { sha256 } from './upload-help.ts';

// Manca la corrente in ogni momento di uno spostamento. Quando torna, ogni file che qualcuno ha caricato c'è ancora, e il lavoro o è finito o si può rifare.

const HELD = { files: 3, bytes: 5e6, others: 0 };

/** Conta tutto ciò che il lavoro chiede ad altri, e a un certo punto smette per sempre di rispondere. */
class Fuse {
  count = 0;
  readonly at: number;
  what = '';
  blown: Promise<void>;
  #blow = (): void => {};
  readonly #hands: Hand[] = [];

  constructor(at: number) {
    this.at = at;
    this.blown = new Promise((resolve) => (this.#blow = resolve));
  }

  async #pass(what: string): Promise<void> {
    if (++this.count !== this.at) return;
    this.what = what;
    for (const hand of this.#hands) hand.stop();
    this.#blow();
    await new Promise(() => {});
  }

  tools: Tools = {
    every: 0,
    notice: 0,
    takeHand: async (computer, files) => {
      const hand = await takeHand(computer, files);
      this.#hands.push(hand);
      return {
        ask: async (step, args, onProgress) => {
          await this.#pass(`prima di ${step}`);
          const answer = await hand.ask<never>(step, args, onProgress);
          await this.#pass(`dopo ${step}`);
          return answer;
        },
        stop: () => hand.stop(),
      };
    },
  };

  wrap(computer: FakeComputer): () => void {
    const { run } = computer;
    computer.run = async (program, args, options) => {
      await this.#pass(`prima di ${program} ${args.join(' ')}`);
      const ran = await run.call(computer, program, args, options);
      await this.#pass(`dopo ${program} ${args.join(' ')}`);
      return ran;
    };
    return () => (computer.run = run);
  }
}

async function settled(helper: Helper): Promise<Storage> {
  for (;;) {
    const { value } = await helper.answer({ op: 'list', ...HELD });
    if (!(value as Storage).looking) return value as Storage;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Uno spostamento in cui la corrente manca al momento numero `at`. Dice che cosa stava succedendo, o null se il lavoro è finito prima. */
async function interrupted(t: TestContext, at: number): Promise<string | null> {
  const computer = await fakeComputer(t);
  const anna = computer.nass.user('anna', { role: 'admin' });
  const files = new Map<string, string>();
  for (let i = 0; i < 5; i++) {
    await anna.upload(`prima ${i}`, `contenuto ${i}`);
    files.set(`prima ${i}`, sha256(`contenuto ${i}`));
  }
  const disk = computer.plug({ kernel: 'sda', size: 1e12 });
  const helper = new Helper(computer, async () => null);
  const [, found] = (await settled(helper)).disks;
  const fuse = new Fuse(at);
  let restore = (): void => {};
  computer.worker = () => {
    restore = fuse.wrap(computer);
    return work(computer, fuse.tools);
  };
  await helper.answer({ op: 'use', disk: found!.id, mark: found!.mark, as: 'archive', erase: true, lose_mind_data: false, held: HELD });
  // Intanto qualcuno carica un file: se il server ha detto che è arrivato, non si deve perdere mai.
  await anna.upload('durante', 'mentre si copia').then(() => files.set('durante', sha256('mentre si copia')), () => {});
  const hasEnded = await Promise.race([computer.rest().then(() => true), fuse.blown.then(() => false)]);
  restore();
  if (hasEnded) return null;

  await computer.reboot();
  await work(computer, { takeHand, every: 1000, notice: 0 });
  const progress = readProgress(computer)!;
  const story = `${fuse.what}\n${computer.said.join('\n')}`;
  assert.equal(hasOrder(computer), false, story);
  assert.equal(existsSync(computer.at('/run/nass-dischi/fermo')), false, story);
  assert.ok(computer.app, `il server è rimasto spento: ${story}`);
  if (progress.job.state === 'failed') {
    // Dove si sta per cancellare, o si cancella, non si riprende da soli: a computer spento qualcuno può aver cambiato disco, e serve di nuovo il sì di chi amministra.
    assert.deepEqual([progress.job.reason, progress.job.can_retry], [{ code: progress.erased === 'no' ? 'changed' : 'erase_interrupted' }, false], story);
    assert.equal(computer.env()['NASS_DATA_DIR'], '/var/lib/nass', story);
  } else {
    assert.equal(progress.job.state, 'done', story);
    assert.equal(computer.env()['NASS_DATA_DIR'], `/mnt/mind-${disk.parts[0]!.uuid!.slice(0, 8)}/nass`, story);
    assert.deepEqual(readdirSync(computer.at('/var/lib/nass')).filter((name) => name.startsWith('nass.db')), ['nass.db.spostato'], story);
    assert.deepEqual((await settled(new Helper(computer, async () => null))).previous!.can, { ok: true }, story);
  }
  const client = computer.nass.login(anna.id);
  const { body } = await client.get('/files?limit=200');
  const names = new Map<string, string>(body.items.map(({ name, id }: { name: string; id: string }) => [name, id]));
  for (const [name, digest] of files) {
    const response = await client.fetch(`/files/${names.get(name)}/content`);
    assert.equal(sha256(new Uint8Array(await response.arrayBuffer())), digest, `${name}: ${story}`);
  }
  return fuse.what;
}

// Se ne provano alcune insieme: quasi tutto il tempo passa ad aspettare.
const LANES = 4;
test('la corrente può mancare in qualunque momento', { concurrency: LANES }, async (t) => {
  let isOver = false;
  let count = 0;
  const lane = async (first: number): Promise<void> => {
    for (let at = first; !isOver; at += LANES) {
      await t.test(`al momento ${at}`, async (t) => {
        const what = await interrupted(t, at);
        if (what) t.diagnostic(what);
        if (what) count++;
        else isOver = true;
      });
    }
  };
  await Promise.all(Array.from({ length: LANES }, (_, i) => lane(i + 1)));
  assert.ok(count > 50, `solo ${count} momenti`);
});
