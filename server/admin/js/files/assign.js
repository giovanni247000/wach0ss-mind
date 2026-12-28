import { classNotes, missingPart, usable } from '../archive.js';
import { classPicker } from '../controls.js';
import { once } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { counted } from '../format.js';
import { noClassNote } from './shelves.js';

// Da classificare: si scelgono dei file, poi la classe che vale per tutti loro. Finché non ce l'hanno li vede solo chi li ha messi.

/** @param {import('./desk.js').Desk} desk @param {{ listing: () => import('./listing.js').Listing, signal: AbortSignal }} options */
export function openAssignment({ context, actions, onrights }, { listing, signal }) {
  /** @type {import('../forms.js').Field | null} */
  let picker = null;
  const place = h('div');
  const reason = h('p', { class: 'hint', role: 'status' });
  const go = h('button', { type: 'button', class: 'primary', onclick: () => once(go, async () => {
    if (obstacle()) return;
    await actions.assign(listing().chosen, picker?.value);
    // Il gruppo seguente può volere altre classi.
    if (picker) picker.value = [];
    update();
  }) });
  const element = h('div', { class: 'assignment' }, place, reason, go);
  const obstacle = () => (!listing().chosen.length ? 'Scegli i file da mettere nella stessa classe.' : !picker?.value.length ? 'Ora scegli la classe.' : missingPart(usable(context, 'files'), picker.value));

  function update() {
    const { length: count } = listing().chosen;
    const text = picker ? obstacle() : '';
    if (reason.textContent !== text) reason.textContent = text;
    const isHeld = document.activeElement === go;
    go.hidden = !picker;
    go.disabled = !!text;
    go.textContent = count ? `Assegna a ${counted(count, 'file', 'file')}` : 'Assegna';
    // Assegnati questi, si riprende dai file che restano.
    if (isHeld && go.disabled) listing().settle();
  }
  /** Le classi sono quelle di adesso. Se una di quelle scelte non si può più usare si riparte da nessuna: le altre da sole lo farebbero vedere a tutti. */
  function build() {
    const classes = usable(context, 'files');
    picker = classes.length ? classPicker({ name: 'class_ids', legend: 'Classe da assegnare', classes, value: picker?.value ?? [], notes: (ids) => classNotes(classes, ids), onpick: update }) : null;
    swap(place, picker ? picker.element : noClassNote(context));
    update();
  }
  onrights(build, signal);
  build();
  return { element, update };
}
