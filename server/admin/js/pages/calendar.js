import { openAgenda } from '../calendar/agenda.js';
import { openBar } from '../calendar/bar.js';
import { VIEWS, openDesk } from '../calendar/desk.js';
import { countOf, filterPane } from '../calendar/filters.js';
import { openHours } from '../calendar/hours.js';
import { openMini } from '../calendar/mini.js';
import { openMonth } from '../calendar/month.js';
import { openSearch } from '../calendar/search.js';
import { monthOf } from '../calendar/store.js';
import { cannotAdd } from '../calendar/words.js';
import { iconButton, textButton } from '../controls.js';
import { undo } from '../dialogs.js';
import { h, swap } from '../dom.js';
import { link } from '../parts.js';

/** @typedef {{ element: HTMLElement, draw: () => void, stop?: () => void, start?: () => void }} View */

/** Sotto questa larghezza il riquadro toglierebbe troppo posto alle ore: si apre quando serve. */
const ROOMY = 1180;
/** Dove una lettera è una lettera, e non un comando. */
const WRITING = 'input:not([type=radio], [type=checkbox]), textarea, select, dialog, [contenteditable], .popup';

/** Calendario: a sinistra il mese piccolo, gli inviti, le persone e le classi; in alto i comandi; sotto, la vista scelta. */
export function calendar(/** @type {import('../parts.js').Page} */ page) {
  const { context, signal } = page;
  const { prefs } = context;
  page.layout('fill');
  const desk = openDesk(page, draw);
  const [bar, mini, filters] = [openBar(desk), openMini(desk), filterPane(desk)];

  const narrow = matchMedia('(max-width: 56rem)');
  narrow.addEventListener('change', draw, { signal });
  let isPaneOpen = prefs.get('calendar.pane', innerWidth >= ROOMY);
  const togglePane = (isOpen = !isPaneOpen) => {
    isPaneOpen = isOpen;
    prefs.set('calendar.pane', isPaneOpen);
    draw();
  };
  const toggle = iconButton({ icon: 'panel', label: '', class: 'cal-pane-button', 'aria-controls': 'riquadro', onclick: () => togglePane() });
  /** Con il riquadro chiuso, un filtro attivo si vede da qui: altrimenti sembrerebbe che manchi qualcosa. */
  const chip = textButton({ icon: 'filter', label: 'Filtri', class: 'cal-filters', onclick: () => {
    const pane = /** @type {HTMLElement} */ (document.getElementById('riquadro'));
    if (pane.getAttribute('popover')) pane.showPopover();
    else togglePane(true);
    // Aprendosi il riquadro questo pulsante sparisce: si arriva dove i filtri si tolgono.
    document.getElementById(desk.filtered().classes.length ? 'f-tutte' : 'f-tutti')?.focus();
  } });
  const card = desk.changes.invites('card');
  const beside = h('div', { class: 'cal-invites' });
  const above = h('div', { class: 'cal-invites' });
  const strip = h('div', { class: 'cal-strip' }, above, h('div', { class: 'cal-waiting' }, desk.changes.invites('line')), chip);
  const note = h('div', { class: 'cal-notes' });
  const stage = h('div', { class: 'cal-stage' });
  const frame = h('div', { class: 'calendar' }, strip, note, stage);

  /** La vista aperta. @type {{ name: string, view: View } | null} */
  let current = null;
  function openView() {
    const name = desk.search() !== null ? 'cerca' : desk.view().value;
    if (current?.name === name) return;
    current?.view.stop?.();
    const view = /** @type {View} */ (name === 'cerca' ? openSearch(desk) : name === 'agenda' ? openAgenda(desk) : name === 'mese' ? openMonth(desk) : openHours(desk));
    current = { name, view };
    swap(stage, view.element);
    frame.dataset.view = name;
    view.start?.();
  }

  let title = '';
  let warned = '';
  function draw() {
    if (title !== desk.title()) page.heading((title = desk.title()));
    openView();
    bar.draw();
    mini.draw();
    filters.draw();
    current?.view.draw();
    frame.dataset.pane = isPaneOpen ? 'open' : 'closed';
    // Il primo invito sta nel riquadro finché si vede, altrimenti in cima all'agenda.
    const place = narrow.matches || !isPaneOpen ? above : beside;
    if (card.parentElement !== place) place.append(card);
    toggle.setAttribute('aria-expanded', String(isPaneOpen));
    toggle.title = isPaneOpen ? 'Nascondi il riquadro' : 'Mostra il riquadro';
    toggle.setAttribute('aria-label', toggle.title);
    const count = countOf(desk.filtered());
    // Cercando, i filtri non valgono.
    chip.hidden = count === 0 || desk.search() !== null;
    chip.lastElementChild?.replaceChildren(count ? `Filtri: ${count}` : 'Filtri');
    warn();
  }
  /** Una griglia vuota perché un mese non è arrivato sembrerebbe un giorno libero. */
  function warn() {
    const { value, days } = desk.view();
    const shown = days ? Array.from({ length: days }, (_, i) => monthOf(desk.first() + i)) : [monthOf(desk.chosen().day)];
    const isFailed = desk.search() === null && value !== 'agenda' && shown.some((month) => desk.store.failure(month) !== null);
    const now = isFailed ? 'manca' : desk.canAdd() ? '' : cannotAdd(context);
    if (now === warned) return;
    warned = now;
    const again = () => h('button', { type: 'button', onclick: () => desk.store.refresh() }, 'Riprova');
    swap(note, isFailed ? h('div', { class: 'notice warn cal-missing', role: 'alert' }, h('p', {}, 'Gli appuntamenti di questo mese non sono arrivati'), again())
      : now && h('p', { class: 'hint' }, `${now}. `, context.me.role === 'admin' && link('#/classi/nuova?area=calendar', 'Creala adesso')));
  }

  document.addEventListener('keydown', (event) => {
    const target = /** @type {Element} */ (event.target);
    if (event.defaultPrevented || event.altKey || target.closest(WRITING) || document.querySelector('dialog[open], .popup')) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z' && !event.shiftKey && undo()) event.preventDefault();
      return;
    }
    const view = VIEWS.find((one) => one.key === key);
    const isLoose = target === document.body || target.tagName === 'H1';
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (view) desk.pick(desk.chosen().day, { view: view.value });
    else if (key === 't') desk.goToday();
    else if (key === 'n' && desk.canAdd()) void desk.create();
    else if (key === '/') desk.seek('');
    else if (step && isLoose && desk.search() === null) desk.turnPage(step);
    else return;
    event.preventDefault();
  }, { signal });
  signal.addEventListener('abort', () => current?.view.stop?.(), { once: true });

  page.heading('Calendario', { mark: toggle, actions: bar.actions });
  page.pane('Mese, persone e classi', mini.element, beside, ...filters.elements);
  page.body.append(frame);
  desk.start();
  draw();
}
