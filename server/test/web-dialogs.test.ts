import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { dialog, key, page, pause, press, read, until, type Element } from './web-dom.ts';
import { byId, go, openWeb, shows } from './web-real.ts';

// Le finestre e i menu che usano tutti (admin/js/dialogs.js, controls.js): dove stanno i messaggi brevi, che fine fa ciò che era cominciato quando le si chiude, quando si apre un menu.

const { document } = page;
interface Dialogs {
  dialog(title: string, content: (close: (result?: unknown) => void) => unknown[]): Promise<unknown>;
  ask(question: { title: string; body: unknown[]; confirm: string; run: () => Promise<unknown> }): Promise<boolean>;
  toast(text: string, isProblem?: boolean, action?: { label: string; run: () => unknown }): void;
}
const load = async (): Promise<Dialogs> => (await import(new URL('../admin/js/dialogs.js', import.meta.url).href)) as Dialogs;
const messages = () => byId('messaggi');

test('i messaggi brevi stanno dentro la finestra che si guarda, e tornano fuori quando si chiude', async (t) => {
  const nass = await startNass(t);
  await openWeb(t, nass, nass.user('marco'));
  const { dialog: open, toast } = await load();
  const closing: (() => void)[] = [];
  const first = open('Prima', (close) => (closing.push(close), ['uno']));
  const second = open('Seconda', (close) => (closing.push(close), ['due']));
  assert.equal(messages().closest('dialog'), dialog());
  assert.ok(read(dialog()!).includes('Seconda'));
  let isUndone = false;
  toast('Spostato', false, { label: 'Annulla', run: () => (isUndone = true) });
  closing[1]!();
  await second;
  assert.ok(read(messages().closest('dialog')!).includes('Prima'), 'chiusa quella sopra, passano a quella sotto');
  closing[0]!();
  await first;
  assert.equal(messages().closest('dialog'), null);
  press('Annulla', messages());
  assert.ok(isUndone, 'il messaggio non si è perso per strada');
});

test('una finestra chiusa mentre l\'azione è a metà dice lo stesso com\'è andata', async (t) => {
  const nass = await startNass(t);
  await openWeb(t, nass, nass.user('marco'));
  const { ask } = await load();
  /** Una domanda di cui si decide quando e come finisce. */
  const question = () => {
    const end = Promise.withResolvers<void>();
    let times = 0;
    const answer = ask({ title: 'Eliminare tutto?', body: ['Non si torna indietro.'], confirm: 'Elimina', run: () => (times++, end.promise) });
    return { answer, end, times: () => times };
  };

  const good = question();
  press('Elimina', dialog()!);
  press('Elimina', dialog()!);
  press('Annulla', dialog()!);
  await until('chiusa', () => dialog() === null);
  good.end.resolve();
  assert.equal(await good.answer, true, 'era già partita, ed è riuscita');
  assert.equal(good.times(), 1);

  const bad = question();
  press('Elimina', dialog()!);
  press('Annulla', dialog()!);
  await until('chiusa', () => dialog() === null);
  // L'errore di ciò che si è chiuso si legge in un messaggio: altrimenti si crederebbe fatto.
  t.mock.method(console, 'error', () => {});
  bad.end.reject(new Error('no'));
  assert.equal(await bad.answer, false);
  await shows('Qualcosa è andato storto');
  messages().replaceChildren();

  const none = question();
  key('Escape');
  press('Annulla', dialog()!);
  assert.equal(await none.answer, false);
  assert.equal(none.times(), 0, 'chi rinuncia non fa partire nulla');
  await go('#/file');
  assert.equal(document.querySelector('dialog'), null);
});

test('il secondo colpo di un doppio clic non preme ciò che il primo ha aperto o scoperto', async (t) => {
  const nass = await startNass(t);
  await openWeb(t, nass, nass.user('marco'));
  const { ask } = await load();
  /** Un colpo del mouse; `times` dice quale, in un doppio clic. */
  const strike = (element: Element, times: number): void => {
    for (const type of ['mousedown', 'mouseup', 'click', ...(times === 2 ? ['dblclick'] : [])]) element.fire(type, { detail: times });
  };
  const done: string[] = [];
  const answers: Promise<boolean>[] = [];
  const button = document.createElement('button');
  button.setAttribute('type', 'button');
  button.append('Elimina utente…');
  button.addEventListener('click', () => {
    done.push('domanda');
    answers.push(ask({ title: 'Eliminare?', body: ['Per sempre.'], confirm: 'Elimina per sempre', run: async () => done.push('eliminato') }));
  });
  document.querySelector('main')!.append(button);
  const confirm = () => dialog()!.querySelectorAll('button').find((one) => one.textContent === 'Elimina per sempre')!;

  strike(button, 1);
  strike(confirm(), 2); // la finestra si è aperta proprio sotto il puntatore
  await pause();
  assert.deepEqual([done, dialog() !== null], [['domanda'], true], 'la domanda è ancora da leggere');
  // Chi l'ha letta conferma con un clic, anche se poi ne fa un altro nello stesso punto: sotto c'è di nuovo il pulsante.
  strike(confirm(), 1);
  strike(button, 2);
  assert.equal(await answers[0], true);
  await until('chiusa', () => dialog() === null);
  assert.deepEqual(done, ['domanda', 'eliminato']);
  strike(button, 1);
  assert.equal(done.length, 3);
  press('Annulla', dialog()!);
  assert.equal(await answers[1], false);
});

test('Esc in un campo di ricerca vuoto chiude la finestra: Safari quel tasto se lo tiene', async (t) => {
  const nass = await startNass(t);
  await openWeb(t, nass, nass.user('marco'));
  const { dialog: open } = await load();
  const { searchBox } = (await import(new URL('../admin/js/controls.js', import.meta.url).href)) as { searchBox(options: object): { element: unknown; input: Element } };
  const { element, input } = searchBox({ label: 'Cerca', onsearch: () => {} });
  const answer = open('Scegli', () => [element]);
  input.focus();
  input.value = 'pr';
  key('Escape');
  assert.deepEqual([input.value, dialog() !== null], ['', true], 'il primo svuota il campo');
  key('Escape');
  assert.equal(await answer, undefined);
  assert.equal(dialog(), null);
});

test('il menu del tasto destro si apre quando il pulsante torna su: Safari chiuderebbe ciò che si è aperto prima', async (t) => {
  const nass = await startNass(t);
  await openWeb(t, nass, nass.user('marco'));
  const { popup } = (await import(new URL('../admin/js/controls.js', import.meta.url).href)) as { popup(anchor: unknown, entries: unknown[], options?: { at?: { x: number; y: number } }): void };
  const menu = () => document.querySelector('.popup:popover-open');
  const place = document.querySelector('main')!;
  const ask = () => popup(place, [{ label: 'Apri', run: () => {} }], { at: { x: 40, y: 60 } });

  place.fire('pointerdown', { pointerType: 'mouse', button: 2 });
  ask();
  assert.equal(menu(), null, 'il pulsante è ancora giù');
  place.fire('pointerup', { pointerType: 'mouse', button: 2 });
  await until('il menu', menu);
  assert.equal(menu()!.style.values['--x'], '40px');
  menu()!.hidePopover();
  await until('chiuso', () => !menu());

  // Il gesto si è interrotto: non si apre nulla più tardi, quando si preme per altro.
  place.fire('pointerdown', { pointerType: 'mouse', button: 2 });
  ask();
  place.fire('pointercancel', { pointerType: 'mouse' });
  place.fire('pointerdown', { pointerType: 'mouse' });
  place.fire('pointerup', { pointerType: 'mouse' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(menu(), null);

  // Con il tasto dei menu della tastiera, o tenendo premuto con un dito, non c'è nulla da aspettare.
  ask();
  assert.ok(menu());
  menu()!.hidePopover();
  await until('chiuso', () => !menu());
  place.fire('pointerdown', { pointerType: 'touch' });
  ask();
  assert.ok(menu());
});
