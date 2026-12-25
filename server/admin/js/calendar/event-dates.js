import { api } from '../api.js';
import { Draft } from './draft.js';
import { dayText, entry, idOf } from './time.js';

// Una data sul server: leggerla, e sapere come si chiama dopo una modifica.

/** @typedef {import('./time.js').Occurrence} Occurrence */
/** Il nome di una data: l'appuntamento, e la sua chiave se si ripete. @typedef {{ id: string, occurrence: string | null }} DateName */
/** Ciò che risponde il server a una modifica. @typedef {{ events: { id: string, rev: number }[], occurrence: DateName | null }} Changed */

/** Senza chiave il server dà la prossima data, o l'ultima. @param {DateName} date @param {AbortSignal} signal @returns {Promise<Occurrence>} */
export const readDate = ({ id, occurrence }, signal) => api.get(`/calendar/events/${id}/occurrence${occurrence === null ? '' : `?key=${encodeURIComponent(occurrence)}`}`, signal);

/** Fin dove si cerca una data spostata, in giorni, prima e dopo. */
const AROUND = 45;
/**
 * La data di una serie che qualcuno ha spostato, o da cui ha tolto proprio quella: con il nome di prima non si trova più. Rende la più vicina, o la prossima.
 * @param {Occurrence} old @param {string} tz @param {AbortSignal} signal @returns {Promise<Occurrence>}
 */
export async function nearestDate(old, tz, signal) {
  const was = entry(old, tz);
  const { items } = await api.get(`/calendar/occurrences?${new URLSearchParams({ from: dayText(was.first - AROUND), to: dayText(was.first + AROUND), tz })}`, signal);
  // Prima il giorno che ha nella serie: portata dalle 9 alle 22 è ancora la stessa data, anche se per ore è più vicina quella del giorno prima.
  const days = (/** @type {Occurrence} */ one) => Math.abs(Draft.of(one).nominal - Draft.of(old).nominal);
  const away = (/** @type {Occurrence} */ one) => Math.abs(entry(one, tz).start - was.start);
  const own = items.filter((/** @type {Occurrence} */ one) => one.id === old.id).sort((/** @type {Occurrence} */ a, /** @type {Occurrence} */ b) => days(a) - days(b) || away(a) - away(b));
  return readDate(own[0] ?? { id: old.id, occurrence: null }, signal);
}

/**
 * Che cosa sono diventati gli appuntamenti cambiati da qui. Ciò che si vede può essere più vecchio di ciò che si è appena salvato: senza questo, la seconda di due modifiche fatte di seguito
 * sembrerebbe scritta sulla versione di un altro.
 */
export function openTrail() {
  /** Una data che ora si chiama in un altro modo. @type {Map<string, DateName & { rev: number }>} */
  const dates = new Map();
  /** La revisione dopo una revisione. @type {Map<string, number>} */
  const revisions = new Map();
  return {
    record(/** @type {Occurrence} */ event, /** @type {Changed} */ { events, occurrence }) {
      const revOf = (/** @type {string} */ id) => events.find((one) => one.id === id)?.rev;
      const [own, other] = [revOf(event.id), occurrence && revOf(occurrence.id)];
      if (own !== undefined && own !== event.rev) revisions.set(`${event.id} ${event.rev}`, own);
      if (occurrence && other && idOf(occurrence) !== idOf(event)) dates.set(`${idOf(event)} ${event.rev}`, { ...occurrence, rev: other });
    },
    /** Una data con il nome e la revisione di adesso. */
    latest(/** @type {Occurrence} */ event) {
      let now = event;
      for (;;) {
        const date = dates.get(`${idOf(now)} ${now.rev}`);
        const rev = date?.rev ?? revisions.get(`${now.id} ${now.rev}`);
        if (rev === undefined) return now;
        now = { ...now, ...date, rev };
      }
    },
  };
}
