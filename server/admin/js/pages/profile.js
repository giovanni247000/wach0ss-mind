import { api } from '../api.js';
import { textButton } from '../controls.js';
import { toastError } from '../dialogs.js';
import { h, swap, throttle } from '../dom.js';
import { toggle } from '../forms.js';
import { bytes } from '../format.js';
import { avatar, link, section } from '../parts.js';
import { about, connection } from '../profile/about.js';
import { deleteAccount } from '../profile/deletion.js';
import { devices } from '../profile/devices.js';
import { editProfile } from '../profile/edit.js';
import { signOut } from '../profile/leaving.js';
import { changePassword } from '../profile/password.js';
import { themes } from '../themes.js';

/** @typedef {import('../parts.js').Page} Page */
/** @typedef {import('../parts.js').Context['me']} Me */

/** Il proprio profilo, per tutti: chi sono, quanto spazio uso, da dove sono entrato. */
export function profile(/** @type {Page} */ page) {
  const { context } = page;
  page.heading('Il tuo profilo');
  const edit = textButton({ icon: 'edit', label: 'Modifica', onclick: () => void editProfile(context) });
  const [who, space, news, server] = [h('div'), h('div'), h('div'), h('div')];
  const linked = devices(page);
  const measure = () => swap(space, usage(context.me));
  const draw = () => {
    swap(who, identity(context.me, edit));
    measure();
    swap(news, notifications(context.me));
    swap(server, connection(context));
  };
  draw();
  page.body.append(h('div', { class: 'profile' }, who, themes(), space, news, linked.element,
    section('Sicurezza', 'Dopo il cambio l\'accesso resta aperto solo qui.', textButton({ icon: 'permissions', label: 'Cambia password', onclick: async () => (await changePassword(context)) && linked.reload() })),
    server, about(context),
    section('Account', null, h('div', { class: 'actions' },
      textButton({ icon: 'logout', label: 'Esci', onclick: () => void signOut(context) }), h('button', { type: 'button', class: 'danger-quiet', onclick: () => void deleteAccount(context) }, 'Elimina account')))));

  page.onrights(draw);
  context.onspace(measure, page.signal);
  // Lo spazio usato cambia con ogni file, ma il server lo dice solo a chi glielo chiede.
  void context.refresh();
  page.onchange(['files'], throttle(() => void (page.signal.aborted || context.refresh()), () => 2000));
}

const identity = (/** @type {Me} */ me, /** @type {HTMLElement} */ edit) => h('section', { class: 'identity', 'aria-label': 'Chi sei' }, avatar(me),
  h('div', {}, h('h2', {}, me.display_name), h('dl', { class: 'facts' }, h('dt', {}, 'Nome utente'), h('dd', {}, me.username), h('dt', {}, 'Ruolo'), h('dd', {}, me.role === 'admin' ? 'Amministra' : 'Utente')),
    me.role === 'admin' && h('p', { class: 'hint' }, link(`#/utenti/${me.id}`, 'La tua scheda tra gli utenti'))),
  edit);

/** Vale su tutti gli iPhone di questa persona: gli avvisi di chi amministra arrivano comunque. */
function notifications(/** @type {Me} */ me) {
  const uploads = toggle({
    name: 'notify-uploads', label: 'Quando qualcuno carica un file', value: me.notifications?.uploads ?? false,
    about: 'Una notifica sui tuoi iPhone, con il nome di chi lo ha caricato. Solo per i file che puoi vedere: di molti insieme ne arriva una sola.',
    onpick: async (on) => {
      try {
        me.notifications = await api.put('/me/notifications', { uploads: on });
      } catch (error) {
        uploads.input.checked = !on;
        toastError(error);
      }
    },
  });
  return section('Notifiche', null, uploads.element);
}

function usage(/** @type {Me} */ { used_bytes: used, quota_bytes: quota }) {
  if (!quota) return section('Spazio usato sul server', null, h('p', { class: 'figure' }, bytes(used)));
  const part = Math.min(1, used / quota);
  return section('Spazio usato sul server', null, h('p', { class: 'figure' }, bytes(used), h('span', {}, ` di ${bytes(quota)}`)),
    h('div', { class: 'bar', 'aria-hidden': true }, h('i', { class: part > 0.9 ? 'nearly-full' : 'files', style: { '--w': `${(part * 100).toFixed(2)}%` } })),
    part === 1 && h('p', { class: 'attention' }, 'Non puoi caricare altro. Chi amministra il server può darti più spazio.'));
}
