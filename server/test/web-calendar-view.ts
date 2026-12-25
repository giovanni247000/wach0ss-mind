import type { TestContext } from 'node:test';
import { startNass, type Client, type Nass } from './help.ts';
import { Element as ElementClass, check, page, pause, set, until, type Element } from './web-dom.ts';
import { byId, openWeb } from './web-real.ts';

// Il calendario aperto nel browser finto, contro il server vero: l'orologio fermo, uno studio con le sue classi, andare a un indirizzo, leggere e trascinare sulla griglia.

const { document } = page;
export const DAY = 86_400_000;
export const at = (text: string): number => Date.parse(text);
/** Un'ora di gennaio 2027, a Roma: `when(13, '9:00')`. */
export const when = (day: number, time: string): number => at(`2027-01-${String(day).padStart(2, '0')}T${time.padStart(5, '0')}:00+01:00`);

/** Sposta l'orologio della pagina e del server; di suo sono le 10:20 di mercoledì 13 gennaio 2027, a Roma. Rende come spostarlo ancora. */
export function clock(t: TestContext, start = when(13, '10:20'), zone = 'Europe/Rome'): (at: number) => void {
  const [real, before] = [Date.now, process.env['TZ']];
  let shift = start - real();
  process.env['TZ'] = zone;
  Date.now = () => real() + shift;
  t.after(() => {
    Date.now = real;
    if (before === undefined) delete process.env['TZ'];
    else process.env['TZ'] = before;
  });
  return (next) => void (shift = next - real());
}

interface Studio {
  nass: Nass;
  /** Amministra, e nelle classi del calendario può fare tutto. */
  anna: Client;
  marco: Client;
  lavoro: string;
  /** Degli altri si vede solo "Occupato". */
  privato: string;
  /** Un appuntamento di Anna; senza altro è di un'ora, nella classe Lavoro. */
  make: (title: string, start: number, more?: Record<string, unknown>, who?: Client) => Promise<any>;
}
export async function studio(t: TestContext): Promise<Studio> {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  const lavoro = nass.klass('calendar', 'Lavoro', { [anna.id]: 'va**', [marco.id]: 'vaoo' });
  const privato = nass.klass('calendar', 'Privato', { [anna.id]: 'vaoo', [marco.id]: 'vaoo' }, { scope: 'busy' });
  return {
    nass, anna, marco, lavoro, privato,
    make: (title, start, more = {}, who = anna) => who.ok(201, 'POST', '/calendar/events', {
      class_id: lavoro, title, tz: 'Europe/Rome', ...(more['all_day'] ? {} : { all_day: false, start, end: start + 3_600_000 }), ...more,
    }),
  };
}

/** Ciò che deve valere sempre. Nel riquadro accanto al menu, che nella pagina viene prima, i titoli sono quelli dei suoi gruppi: l'ordine si guarda nel resto. */
export function verify(): void {
  const pane = byId('riquadro');
  const before = pane.hidden;
  pane.hidden = true;
  try {
    check();
  } finally {
    pane.hidden = before;
  }
}
const isDone = (): boolean => document.querySelector('.calendar') !== null && !document.querySelector('.cal-state .skeleton')
  && !document.querySelectorAll('.cal-top > .cal-spinner, .cal-grid > .cal-spinner').some((one) => one.visible);
/** Aspetta di essere a un indirizzo, con tutto ciò che serve arrivato. */
export async function arrived(hash: string): Promise<void> {
  await until(`l'indirizzo ${hash}`, () => page.location.hash === hash && isDone()).catch((error: Error) => {
    throw new Error(`da ${page.location.hash}: ${error.message}`);
  });
  await pause();
  verify();
}
/** Va a un indirizzo; `to` è dove si arriva, se è un altro. */
export async function visit(hash: string, to = hash): Promise<void> {
  page.location.hash = hash;
  await arrived(to);
}
export async function openCalendar(t: TestContext, nass: Nass, person: Client, hash = '#/calendario/settimana/2027-01-13', to = hash): Promise<void> {
  await openWeb(t, nass, person, '#/profilo');
  await visit(hash, to);
}

/** L'id di un giorno: `m` nel mese, `t` sopra le ore, `g` nel mese piccolo. */
export const dayId = (prefix: 'm' | 't' | 'g', date: string): string => `${prefix}-${Date.parse(date) / DAY}`;
/** Preme come fa un browser: prima ci mette il fuoco. */
export function tap(element: Element): void {
  element.focus();
  element.click();
}
/** Dà un'altezza all'agenda, che nel browser finto non ne ha: da lì chiede altri mesi quando un bordo è vicino. */
export function stretch(): void {
  const list = document.querySelector('.cal-agenda')!;
  list.clientHeight = list.scrollHeight = 600;
  list.fire('scroll');
}
export const title = (): string => document.querySelector('h1')!.textContent;
/** Sceglie una vista dalla barra. */
export const choose = (view: string): void => set(document.querySelector(`.segmented input[value=${view}]`)!, true);
/** Ciò che si sente di un appuntamento: l'etichetta, o il testo nascosto di un "Occupato". */
const said = (element: Element): string => element.getAttribute('aria-label') ?? element.querySelector('.hidden-text')?.textContent ?? '';
/** Gli appuntamenti disegnati nella vista, uno per riquadro, nell'ordine della pagina. */
export const boxes = (within = '.cal-stage'): string[] => document.querySelectorAll(`${within} [data-kind]`).filter((one) => one.tagName !== 'SPAN' && one.visible).map(said);
/** Il riquadro di un appuntamento, dal titolo. */
export const box = (name: string): Element | undefined => document.querySelectorAll('.cal-stage [data-kind]').find((one) => one.tagName !== 'SPAN' && said(one).startsWith(name));
export const found = (name: string): Promise<Element> => until(`il riquadro di ${name}`, () => box(name));

/** Fa occupare spazio a ciò che sta nell'agenda, fino alla fine della prova: ogni parte è alta 60, e lo schermo 600. Rende quanto dista dalla cima ciò che si legge in un giorno. */
export function measured(t: TestContext): (day: string) => number {
  const real = ElementClass.prototype.getBoundingClientRect;
  const box = (top: number, height: number) => ({ x: 0, y: top, top, left: 0, bottom: top + height, right: 900, width: 900, height });
  ElementClass.prototype.getBoundingClientRect = function (this: Element) {
    const scroller = this.closest('.cal-agenda');
    if (!scroller) return real.call(this);
    scroller.clientHeight = 600;
    const parts = scroller.children[1]!.children;
    const at = parts.indexOf(this);
    if (at >= 0) this.offsetHeight = 60;
    return this === scroller ? box(0, 600) : box((at < 0 ? parts.length : at) * 60 - scroller.scrollTop, 60);
  };
  t.after(() => void (ElementClass.prototype.getBoundingClientRect = real));
  return (day) => document.querySelector(`.cal-agenda [data-day=${Date.parse(day) / DAY}]`)!.getBoundingClientRect().top;
}

/** Un giorno è largo 100 e un'ora alta 56, con la mezzanotte in cima: il browser finto da solo non misura niente. */
const [WIDTH, HEIGHT] = [100, 56];
/** Prepara la griglia delle ore. Rende il punto di un giorno, contato dal primo, a un'ora. */
export function grid(): { columns: Element; point: (day: number, time: string) => { clientX: number; clientY: number } } {
  const [columns, scroller] = [document.querySelector('.cal-columns')!, document.querySelector('.cal-hours')!];
  const place = (element: Element, top: number, bottom: number) => {
    element.getBoundingClientRect = () => ({ x: 0, y: top, top, left: 0, bottom, right: 700, width: 700, height: bottom - top });
  };
  columns.clientWidth = columns.children.length * WIDTH;
  place(columns, 0, 24 * HEIGHT);
  place(scroller, -1000, 24 * HEIGHT + 1000);
  return { columns, point: (day, time) => {
    const [hour, minute] = time.split(':').map(Number);
    return { clientX: day * WIDTH + 50, clientY: (hour! + minute! / 60) * HEIGHT };
  } };
}
/** Un puntatore: preme, si muove, lascia. Quello che manda il browser dopo, il clic, arriva da sé; se ciò che si è premuto è stato ridisegnato, lo riceve la griglia. */
export function pointer(pointerType: 'mouse' | 'touch' = 'mouse') {
  const { columns } = grid();
  const event = { pointerId: 1, isPrimary: true, button: 0, pointerType };
  let held: Element = columns;
  let last = {};
  return {
    down(point: object, target: Element = columns): void {
      held = target;
      last = point;
      target.fire('pointerdown', { ...event, ...point });
    },
    move(point: object): void {
      last = point;
      columns.fire('pointermove', { ...event, ...point });
    },
    up(): void {
      columns.fire('pointerup', { ...event, ...last });
      (held.isConnected ? held : columns).fire('click', { ...event, ...last });
    },
  };
}
/** L'orario della sagoma che si sta trascinando. */
export const ghost = (): string => document.querySelectorAll('.cal-ghost').map((one) => one.children.at(-1)!.textContent || one.textContent).join(' + ');
