// Un server finto che rispetta docs/API.md per le sole rotte che usa l'amministrazione: tiene nota di ogni richiesta e sa rifiutare, tacere e cadere a comando.
// Rifiuta ciò che il contratto non prevede, così una richiesta sbagliata si nota subito.
import { KINDS } from '../src/admin/activity-routes.ts';

type Grant = { view: boolean; add: boolean; edit: string; delete: string };
type User = Record<string, any> & { id: string; grants: (Grant & { class_id: string })[] };
type Class = Record<string, any> & { id: string; default_grant: Grant };
type Call = { method: string; path: string; body: any };

export const CONTRIBUTE: Grant = { view: true, add: true, edit: 'own', delete: 'own' };
export const READ: Grant = { view: true, add: false, edit: 'none', delete: 'none' };
const NONE: Grant = { view: false, add: false, edit: 'none', delete: 'none' };
export const FINGERPRINT = '22bdd9312e637791'.padEnd(64, '0');

class Refusal extends Error {
  status: number;
  code: string;
  details: object;
  constructor(status: number, code: string, message: string, details: object = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
const invalid = (fields: Record<string, string>) => new Refusal(422, 'validation', 'Alcuni dati non vanno bene.', { fields });

/** Solo i campi previsti: uno in più è un errore del pannello. */
function only(body: any, allowed: string[], required: string[] = []): void {
  for (const key of Object.keys(body ?? {})) if (!allowed.includes(key)) throw new Error(`campo non previsto dal contratto: ${key}`);
  for (const key of required) if (body?.[key] === undefined) throw new Error(`manca un campo obbligatorio: ${key}`);
}
function checkGrant(grant: any, id: string): Grant {
  only(grant, [id, 'view', 'add', 'edit', 'delete'].filter(Boolean), ['view', 'add', 'edit', 'delete']);
  return grant.view ? { view: true, add: grant.add, edit: grant.edit, delete: grant.delete } : NONE;
}

export class FakeServer {
  calls: Call[] = [];
  users: User[] = [];
  classes: Class[] = [];
  activity: any[] = [];
  settings = { server_name: 'Casa', remote_address: null as string | null, trash_days: 30, allow_unclassified: true };
  stats: any = {
    disk: { total: 1e12, free: 4e11 }, files: { count: 0, bytes: 0 }, trash: { count: 0, bytes: 0 }, by_kind: [], by_class: [], by_user: [],
    server: { version: '1.0.0', node: '24.7.0', platform: 'linux', arch: 'arm64', uptime: 7200, started_at: Date.now() - 7_200_000, last_backup_at: null, nightly_backup: false },
  };
  needsSetup = false;
  passwords = new Map<string, string>();
  tokens = new Map<string, string>();
  /** Prossime risposte forzate: `"PUT /admin/users/"` → una funzione che lancia o aspetta. */
  traps: { match: string; work: () => unknown }[] = [];
  down = false;
  #streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  #serial = 0;

  id(prefix: string): string {
    return `${prefix}${String(++this.#serial).padStart(3, '0')}`;
  }
  addUser(display_name: string, more: Partial<User> = {}): User {
    const username = more['username'] ?? display_name.toLowerCase();
    const user: User = {
      id: this.id('u'), username, display_name, color: '#2E7DD1', role: 'member', active: true, can: { music: true, shared_playlists: true }, quota_bytes: null, used_bytes: 0,
      created_at: Date.now(), last_seen_at: Date.now() - 3_600_000, has_password: true, invite_expires_at: null, session_count: 1, grants: [], ...more,
    };
    this.users.push(user);
    if (user['has_password']) this.passwords.set(user.id, 'password-lunga');
    for (const klass of this.classes) if (klass.default_grant.view) user.grants.push({ class_id: klass.id, ...klass.default_grant });
    return user;
  }
  addClass(name: string, more: Partial<Class> = {}): Class {
    const klass: Class = {
      id: this.id('c'), area: 'files', name, color: '#2E7DD1', icon: 'document', description: '', scope: 'shared', position: this.classes.length, name_template: null, subclasses: [],
      default_grant: CONTRIBUTE, item_count: 0, ...more,
    };
    this.classes.push(klass);
    for (const user of this.users) if (klass.default_grant.view) user.grants.push({ class_id: klass.id, ...klass.default_grant });
    return klass;
  }
  /** Le richieste fatte finora che cambiano qualcosa, e le dimentica. */
  writes(): Call[] {
    const writes = this.calls.filter((call) => call.method !== 'GET' && !call.path.startsWith('/auth'));
    this.calls = [];
    return writes;
  }
  /** Segnale dal vivo, come se avesse modificato qualcun altro. */
  signal(topics: string[], origin = 'altra-sessione'): void {
    for (const stream of this.#streams) stream.enqueue(new TextEncoder().encode(`event: change\ndata: ${JSON.stringify({ topics, origin })}\n\n`));
  }
  /** Il server sta per fermarsi, e dice perché. */
  leave(away: 'disk' | 'disk_error'): void {
    for (const stream of this.#streams) stream.enqueue(new TextEncoder().encode(`event: away\ndata: ${JSON.stringify({ topics: [], origin: null, away })}\n\n`));
  }
  dropStreams(): void {
    for (const stream of this.#streams) stream.close();
    this.#streams.clear();
  }
  get listeners(): number {
    return this.#streams.size;
  }

  fetch = async (url: string, options: RequestInit = {}): Promise<Response> => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    options.signal?.throwIfAborted();
    if (this.down) throw new TypeError('fetch failed');
    if (!url.startsWith('/api/v1/')) throw new Error(`fuori dal contratto: ${url}`);
    const method = options.method ?? 'GET';
    const path = url.slice('/api/v1'.length);
    const body = options.body === undefined || options.body === null ? undefined : JSON.parse(String(options.body));
    this.calls.push({ method, path, body });
    const token = new Headers(options.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    try {
      const at = this.traps.findIndex(({ match }) => `${method} ${path}`.startsWith(match));
      if (at >= 0) {
        await this.traps.splice(at, 1)[0]!.work();
        // Come una richiesta vera, interrotta nel frattempo.
        options.signal?.throwIfAborted();
      }
      const result = this.#answer(method, new URL(path, 'http://x'), body, token, options.signal ?? undefined);
      if (result instanceof Response) return result;
      return result === undefined ? new Response(null, { status: 204 }) : Response.json(structuredClone(result));
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return Response.json({ error: { code: error.code, message: error.message, details: error.details } }, { status: error.status });
    }
  };
  refuse(match: string, status: number, code: string, message: string, details: object = {}): void {
    this.traps.push({ match, work: () => { throw new Refusal(status, code, message, details); } });
  }

  #answer(method: string, url: URL, body: any, token: string, signal?: AbortSignal): unknown {
    const route = `${method} ${url.pathname}`;
    const query = url.searchParams;
    if (route === 'GET /info') return { product: 'nass', api: 1, version: '1.0.0', server_id: 's', name: this.settings.server_name, needs_setup: this.needsSetup };
    if (route === 'POST /setup') return this.#setup(body);
    if (route === 'POST /auth/login') {
      only(body, ['username', 'password', 'device'], ['username', 'password', 'device']);
      const user = this.users.find((u) => u['username'] === body.username);
      if (!user || this.passwords.get(user.id) !== body.password) throw new Refusal(401, 'invalid_credentials', 'Nome utente o password non corretti.');
      return this.#session(user);
    }
    const me = this.users.find((u) => u.id === this.tokens.get(token) && u['active']);
    if (!me) throw new Refusal(401, 'unauthorized', 'La sessione è finita. Accedi di nuovo.');
    if (route === 'POST /auth/logout') return void this.tokens.delete(token);
    if (route === 'GET /bootstrap') return this.#bootstrap(me, token);
    if (route === 'GET /live') return this.#live(signal);
    if (route === 'POST /me/password') {
      only(body, ['current_password', 'new_password'], ['current_password', 'new_password']);
      if (this.passwords.get(me.id) !== body.current_password) throw new Refusal(401, 'invalid_credentials', 'La password attuale non è corretta.');
      return void this.passwords.set(me.id, body.new_password);
    }
    if (route === 'GET /me/sessions') {
      const now = Date.now();
      return { items: [{ id: `sessione-${token}`, device_name: 'Safari su Mac', platform: 'web', app_version: null, created_at: now, last_used_at: now, last_ip: '192.168.1.50', current: true }] };
    }
    // L'archivio, il calendario e la musica qui sono vuoti: le loro pagine si provano contro il server vero (web-real.ts).
    if (route === 'GET /files/summary') return { total: 0, unplaced: 0, unclassified: 0, by_class: {}, by_kind: {}, trash: 0 };
    if (/^GET \/(notices|files|folders|trash|playlists|calendar\/(occurrences|invites|search)|music\/(tracks|albums|artists))$/.test(route)) return { items: [], next_cursor: null };
    if (me['role'] !== 'admin') throw new Refusal(403, 'forbidden', 'Serve un amministratore.');
    if (route === 'DELETE /trash') return void (this.stats.trash = { count: 0, bytes: 0 });
    const [, area, kind, id, action] = url.pathname.split('/');
    if (area !== 'admin') throw new Error(`rotta non prevista: ${route}`);
    if (route === 'GET /admin/stats') return this.stats;
    if (route === 'GET /admin/disks') {
      const { last_backup_at, nightly_backup } = this.stats.server;
      return { available: false, reason: 'system', held: this.stats.files, copy: null, last_backup_at, nightly_backup };
    }
    if (route === 'GET /admin/connection') return { addresses: this.#addresses(), fingerprint: FINGERPRINT, pair_link: `nass://pair?h=192.168.1.20:8443&fp=${FINGERPRINT}&n=Casa` };
    if (route === 'GET /admin/qr') {
      if (!/^(nass|https):\/\//.test(query.get('data') ?? '')) throw invalid({ data: 'Link non valido.' });
      return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'Content-Type': 'image/svg+xml' } });
    }
    if (route === 'GET /admin/notices') return { items: [] };
    if (route === 'GET /admin/push') return { state: 'off', key_id: null, devices: 0, reason: null };
    if (route === 'GET /admin/settings') return this.settings;
    if (route === 'PATCH /admin/settings') {
      only(body, Object.keys(this.settings));
      return Object.assign(this.settings, body);
    }
    if (route === 'GET /admin/activity') {
      const kinds: readonly string[] | null = query.get('kind') ? KINDS[query.get('kind') as keyof typeof KINDS] : null;
      const mine = this.activity.filter((entry) => (!query.get('user') || entry.user_id === query.get('user')) && (!kinds || kinds.includes(entry.action.split('.')[0]!)));
      const from = Number(query.get('cursor') ?? 0);
      const to = from + Number(query.get('limit') ?? 50);
      return { items: mine.slice(from, to), next_cursor: to < mine.length ? String(to) : null };
    }
    if (kind === 'users') return this.#usersRoute(method, id, action, body, me);
    if (kind === 'classes') return this.#classesRoute(method, id, action, body, query);
    throw new Error(`rotta non prevista: ${route}`);
  }

  #session(user: User) {
    const token = this.id('token');
    this.tokens.set(token, user.id);
    return { token, session_id: `sessione-${token}`, user: this.#plain(user) };
  }
  #setup(body: any) {
    only(body, ['setup_code', 'server_name', 'username', 'display_name', 'password', 'starter_classes', 'device'], ['setup_code', 'server_name', 'username', 'display_name', 'password', 'device']);
    if (!this.needsSetup) throw new Refusal(409, 'setup_done', 'Il server è già configurato.');
    if (body.setup_code !== 'K7QF-2M9X') throw new Refusal(403, 'invalid_code', 'Il codice non è valido.');
    this.needsSetup = false;
    this.settings.server_name = body.server_name;
    const user = this.addUser(body.display_name, { username: body.username, role: 'admin' });
    this.passwords.set(user.id, body.password);
    if (body.starter_classes) this.addClass('Documenti');
    return this.#session(user);
  }
  #addresses() {
    return { local: ['https://192.168.1.20:8443', 'https://nass.local:8443'], remote: this.settings.remote_address };
  }
  #plain({ id, username, display_name, color, role, active }: any) {
    return { id, username, display_name, color, role, active };
  }
  #bootstrap(me: User, token: string) {
    return {
      server: { id: 's', name: this.settings.server_name, version: '1.0.0', fingerprint: FINGERPRINT, addresses: this.#addresses(), trash_days: this.settings.trash_days, allow_unclassified: true, features: {} },
      me: { ...this.#plain(me), can: me['can'], quota_bytes: null, used_bytes: 0, session_id: `sessione-${token}`, notifications: { uploads: false, push: false } },
      users: this.users.map((user) => this.#plain(user)), classes: this.classes.map(({ default_grant, item_count, ...klass }) => ({ ...klass, grant: CONTRIBUTE })), expense_classes: [],
    };
  }
  #live(signal?: AbortSignal): Response {
    let mine: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        mine = controller;
        this.#streams.add(controller);
        controller.enqueue(new TextEncoder().encode(': ciao\n\n'));
      },
      cancel: () => void this.#streams.delete(mine),
    });
    signal?.addEventListener('abort', () => {
      if (this.#streams.delete(mine)) mine.error(new DOMException('Aborted', 'AbortError'));
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }
  #invite(user: User) {
    user['invite_expires_at'] = Date.now() + 7 * 86_400_000;
    const code = 'ABCD-EFGH';
    return { code, expires_at: user['invite_expires_at'], link: `nass://invite?h=192.168.1.20:8443&c=${code}`, web_link: `https://nass.example/i#c=${code}`, message: `Ciao ${user['display_name']}, apri il link: https://nass.example/i#c=${code}` };
  }

  #usersRoute(method: string, id: string | undefined, action: string | undefined, body: any, me: User): unknown {
    if (!id && method === 'GET') return { items: this.users };
    const fields = ['username', 'display_name', 'color', 'role', 'can', 'quota_bytes'];
    if (!id && method === 'POST') {
      only(body, [...fields, 'password', 'copy_grants_from', 'grants'], ['username', 'display_name']);
      if (this.users.some((user) => user['username'] === body.username)) throw new Refusal(409, 'name_taken', 'Questo nome utente esiste già.');
      const { copy_grants_from, grants, ...rest } = body;
      const user = this.addUser(body.display_name, { ...rest, has_password: false, last_seen_at: null, session_count: 0 });
      if (grants) user.grants = grants.map((grant: any) => ({ class_id: grant.class_id, ...checkGrant(grant, 'class_id') })).filter((grant: Grant) => grant.view);
      if (copy_grants_from) user.grants = structuredClone(this.users.find((other) => other.id === copy_grants_from)!.grants);
      return { user, invite: this.#invite(user) };
    }
    const user = this.users.find((other) => other.id === id);
    if (!user) throw new Refusal(404, 'not_found', 'Questo utente non esiste più.');
    if (action === 'grants' && method === 'PUT') {
      only(body, ['grants'], ['grants']);
      for (const row of body.grants) this.#grant(user, row.class_id, checkGrant(row, 'class_id'));
      return user;
    }
    if (action === 'invite' && method === 'POST') return this.#invite(user);
    if (action === 'sessions' && method === 'DELETE') return void (user['session_count'] = 0);
    if (action) throw new Error(`rotta non prevista: ${method} users/${action}`);
    if (method === 'PATCH') {
      only(body, [...fields, 'active']);
      return Object.assign(user, body);
    }
    if (method === 'DELETE') {
      only(body, ['transfer_to'], ['transfer_to']);
      if (user === me || body.transfer_to === user.id) throw invalid({ transfer_to: 'Scegli un\'altra persona.' });
      return void (this.users = this.users.filter((other) => other !== user));
    }
    throw new Error(`rotta non prevista: ${method} users`);
  }
  #grant(user: User, classId: string, grant: Grant): void {
    if (!this.classes.some((klass) => klass.id === classId)) throw invalid({ grants: 'Una delle classi non esiste più.' });
    user.grants = user.grants.filter((row) => row.class_id !== classId);
    if (grant.view) user.grants.push({ class_id: classId, ...grant });
  }
  #adminClass(klass: Class) {
    return { ...klass, grants: this.users.flatMap((user) => user.grants.filter((grant) => grant.class_id === klass.id).map(({ class_id, ...grant }) => ({ user_id: user.id, ...grant }))) };
  }
  #classesRoute(method: string, id: string | undefined, action: string | undefined, body: any, query: URLSearchParams): unknown {
    const fields = ['name', 'color', 'icon', 'description', 'scope', 'name_template', 'default_grant'];
    if (!id && method === 'GET') return { items: this.classes.map((klass) => this.#adminClass(klass)) };
    if (!id && method === 'POST') {
      only(body, ['area', ...fields], ['area', 'name', 'color', 'icon']);
      return this.#adminClass(this.addClass(body.name, { ...body, default_grant: checkGrant(body.default_grant, '') }));
    }
    if (id === 'order' && method === 'PUT') {
      only(body, ['area', 'ids'], ['area', 'ids']);
      const mine = this.classes.filter((klass) => klass['area'] === body.area);
      if ([...body.ids].sort().join() !== mine.map((klass) => klass.id).sort().join()) throw invalid({ ids: 'L\'elenco non è completo.' });
      this.classes = [...this.classes.filter((klass) => klass['area'] !== body.area), ...body.ids.map((one: string) => mine.find((klass) => klass.id === one)!)];
      return undefined;
    }
    const klass = this.classes.find((other) => other.id === id);
    if (!klass) throw new Refusal(404, 'not_found', 'Questa classe non esiste più.');
    if (action === 'grants' && method === 'PUT') {
      only(body, ['grants'], ['grants']);
      for (const row of body.grants) this.#grant(this.users.find((user) => user.id === row.user_id)!, klass.id, checkGrant(row, 'user_id'));
      return this.#adminClass(klass);
    }
    if (method === 'PATCH') {
      only(body, fields);
      const privacy = { shared: 0, busy: 1, personal: 2 } as Record<string, number>;
      if (body.scope && privacy[body.scope]! < privacy[klass['scope']]! && klass['item_count']) throw new Refusal(409, 'class_in_use', 'Contiene elementi di altre persone.', { count: klass['item_count'] });
      return this.#adminClass(Object.assign(klass, body));
    }
    if (method === 'DELETE') {
      if (klass['item_count'] && !query.get('reassign_to')) throw new Refusal(409, 'class_in_use', 'La classe è ancora usata.', { count: klass['item_count'] });
      this.classes = this.classes.filter((other) => other !== klass);
      for (const user of this.users) user.grants = user.grants.filter((grant) => grant.class_id !== klass.id);
      return undefined;
    }
    throw new Error(`rotta non prevista: ${method} classes`);
  }
}
