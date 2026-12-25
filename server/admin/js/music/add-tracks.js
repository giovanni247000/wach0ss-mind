import { keyring } from '../api.js';
import { searchBox } from '../controls.js';
import { ask, attempt, dialog, messageOf, problemLine } from '../dialogs.js';
import { h } from '../dom.js';
import { counted } from '../format.js';
import { failure } from '../parts.js';
import { addTracks } from './add.js';
import { trackCover } from './covers.js';
import { Field } from './field.js';
import { artistOf } from './groups.js';
import { titleOf } from './names.js';
import { timeOf } from './rows.js';
import { say } from './states.js';
import { Tracks } from './tracks.js';

// «Aggiungi brani»: si cercano e si scelgono quelli da mettere in fondo a una playlist.

/** @typedef {import('../archive.js').Item} Item */

/** @param {import('../parts.js').Context} context @param {import('./edits.js').Edits} edits */
export async function addTracksTo(context, edits) {
  const { playlist } = edits;
  if (!playlist) return;
  const stop = new AbortController();
  const signal = AbortSignal.any([context.signal, stop.signal]);
  const keyFor = keyring();
  /** Nell'ordine in cui si scelgono: restano anche cercando altro. @type {Map<string, Item>} */
  const chosen = new Map();
  /** Rinunciare per sbaglio, con Esc, vorrebbe dire ricominciare da capo. */
  const leave = () => !chosen.size || ask({
    title: 'Chiudere senza aggiungerli?', confirm: 'Chiudi', run: async () => {},
    body: [h('p', {}, chosen.size === 1 ? 'Il brano scelto non è ancora nella playlist.' : `${counted(chosen.size, 'brano scelto', 'brani scelti')} non sono ancora nella playlist.`)],
  });

  await dialog('Aggiungi brani', (close) => {
    const present = new Set(edits.entries.map(({ file }) => file.id));
    const list = h('ul', { 'aria-label': 'Brani' });
    const state = h('div');
    const problem = problemLine();
    const send = h('button', { type: 'button', class: 'primary', disabled: true, onclick: () => void attempt(send, problem, async () => {
      const tracks = [...chosen.values()];
      await addTracks(context, playlist, tracks, keyFor(tracks.map(({ id }) => id)));
      close();
    }) }, 'Aggiungi');
    function pick(/** @type {Item} */ track, /** @type {boolean} */ isChosen) {
      if (isChosen) chosen.set(track.id, track);
      else chosen.delete(track.id);
      send.disabled = !chosen.size;
      send.textContent = chosen.size ? `Aggiungi ${chosen.size}` : 'Aggiungi';
    }

    const box = h('div', { class: 'choices-room' });
    /** @type {Field<Item>} */
    const field = new Field({
      area: list, scroller: () => box, signal, most: 200, main: 'input', idOf: ({ id }) => id, menu: () => [],
      words: (track) => ({ title: titleOf(track), detail: [present.has(track.id) && 'Già nella playlist', artistOf(track), timeOf(track)].filter(Boolean).join(' · ') }),
      build: (track, { title, detail }) => h('li', { 'data-id': track.id }, h('label', { class: 'pick' },
        h('input', { type: 'checkbox', checked: chosen.has(track.id), tabIndex: -1, onchange: (/** @type {any} */ event) => pick(track, event.currentTarget.checked) }),
        trackCover(context, track), h('span', { class: 'pick-text' }, h('span', { class: 'pick-name', title, dir: 'auto' }, title), h('span', { class: 'hint' }, detail)))),
    });
    box.append(list, state, field.end);

    let words = '';
    /** Ciò che si vede: i risultati di prima restano finché non arrivano i nuovi. @type {Tracks | null} */
    let shown = null;
    /** @type {Tracks | null} */
    let asked = null;
    function draw() {
      if (!asked) return;
      const isNew = shown !== asked && (asked.ready || !!asked.error);
      if (isNew) shown = asked;
      box.setAttribute('aria-busy', String(shown !== asked));
      if (!shown) return say(state, 'attesa', () => h('p', { class: 'hint' }, 'Cerco i brani'));
      const now = shown;
      const { items, error, stuck, hasMore } = now;
      field.draw([{ box: list, items }], { isNew, more: hasMore && !stuck ? () => void now.more() : null });
      if (isNew) box.scrollTop = 0;
      const failed = error ?? stuck;
      if (failed) say(state, `errore ${messageOf(failed)}`, () => failure(failed, () => (error ? look(words) : void now.more())));
      else say(state, items.length ? '' : `vuoto ${words}`, () => h('p', { class: 'hint' }, words ? `Nessun risultato per “${words}”` : 'Ancora niente musica'));
    }
    function look(/** @type {string} */ text) {
      words = text;
      asked?.leave();
      asked = new Tracks({ words, classId: '', sort: words ? 'title' : 'recent' });
      asked.onchange = draw;
      void asked.read();
      draw();
    }
    const search = searchBox({ label: 'Cerca un brano', id: 'c-cerca-brano', onsearch: look });
    search.input.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      field.enter();
    });
    signal.addEventListener('abort', () => asked?.leave());
    look('');
    return [h('p', { class: 'hint dialog-about', dir: 'auto' }, playlist.name), search.element, box, problem, h('div', { class: 'actions' }, send, h('button', { type: 'button', onclick: () => close() }, 'Annulla'))];
  }, { class: 'dialog-tall', leave });
  stop.abort();
}
