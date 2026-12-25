import { api } from '../api.js';
import { ask } from '../dialogs.js';
import { h } from '../dom.js';
import { counted } from '../format.js';

/** Uscire dal profilo: prima si dice che cosa sparisce da questo browser. */
export async function signOut(/** @type {import('../parts.js').Context} */ { server, uploads, signOut: leave }) {
  const active = uploads.active();
  const life = new AbortController();
  const silent = h('p', { class: 'attention', role: 'status', hidden: true }, 'Adesso il server non risponde: questo browser resterà tra i dispositivi collegati finché non lo scolleghi da un altro.');
  void api.get('/info', life.signal).catch(() => (silent.hidden = false));
  const sure = await ask({
    title: `Uscire da ${server.name}?`, confirm: active ? 'Esci lo stesso' : 'Esci', danger: active > 0,
    body: [
      active > 0 && h('p', {}, `${counted(active, 'file non è ancora arrivato al server: uscendo resta', 'file non sono ancora arrivati al server: uscendo restano')} solo su questo computer.`),
      h('p', {}, 'Da questo browser spariscono l\'accesso e la coda di ascolto. Sul server resta tutto.'), silent,
    ],
    // Chiesto già qui: la cornice, che lo chiederebbe per conto suo, non trova più niente in corso.
    run: async () => void (active && (await uploads.stop())),
  });
  life.abort();
  if (sure) await leave();
}
