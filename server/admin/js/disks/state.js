// Ciò che il server risponde sui dischi (docs/API.md, «Dischi»). I significati sono spiegati in server/src/storage/protocol.ts.

/** @typedef {{ code: string, [detail: string]: any }} Reason */
/** @typedef {{ ok: true } | ({ ok: false } & Reason)} Verdict si può, o perché no */
/** @typedef {{ ok: true, erase: boolean, room: number } | ({ ok: false } & Reason)} Choice `erase`: prima si cancella tutto ciò che contiene; `room`: quanto spazio ci sarebbe per Mind */
/** @typedef {'disk' | 'stick' | 'card' | 'memory' | 'internal'} Kind */
/** @typedef {{ name: string | null, kind: Kind, size: number, title: string, about: string }} Known `title`: come chiamarlo; `about`: "Disco USB da 1 TB" */
/** @typedef {{ id: string, key: string | null, label: string | null, format: string | null, size: number, used: number | null, free: number | null, readable: boolean }} Part */
/**
 * @typedef {{
 *   what: 'archive' | 'copy' | 'previous' | 'arriving', part: string, path: string[], server_id: string, server_name: string, ours: boolean, files: number | null, at: number | null, is_newer: boolean,
 * }} MindData
 */
/**
 * @typedef {{
 *   state: 'files' | 'empty' | 'blank' | 'unreadable', why: 'encrypted' | 'mac' | 'volume' | 'program' | 'format' | 'broken' | 'unknown' | null, used: number | null, names: string[], more: number, hidden: boolean,
 *   system: 'windows' | 'linux' | 'raspberry' | 'mac' | null, mind: MindData | null,
 * }} Contents
 */
/**
 * @typedef {Known & {
 *   id: string, key: string, serial: string | null, uses: ('system' | 'archive' | 'backup' | 'previous' | 'job' | 'other')[], parts: Part[], contents: Contents | null, mark: string,
 *   can: { look: Verdict, eject: Verdict, erase: Verdict, archive: Choice, backup: Choice, adopt: Verdict },
 * }} Disk
 */
/** `elsewhere`: le copie non vanno su un disco di questo computer, ma per esempio in una cartella della rete. @typedef {Known & { disk: string | null, elsewhere: boolean, folder: string, last_seen_at: number | null, managed: boolean }} BackupDisk */
/** @typedef {Known & { disk: string | null, bytes: number, moved_at: number, can: Verdict }} Previous */
/**
 * @typedef {{
 *   id: string, kind: 'archive' | 'adopt' | 'backup' | 'cleanup' | 'discard', disk: Known & { id: string | null }, state: 'running' | 'switching' | 'done' | 'failed' | 'stopped',
 *   step: 'wait' | 'erase' | 'connect' | 'copy' | 'check' | 'switch' | 'clean', reason: Reason | null, done: number, total: number, left: number | null, started_at: number, at: number,
 *   resumed: boolean, can_stop: boolean, can_retry: boolean,
 * }} Job
 */
/**
 * L'ultima copia di sicurezza. Con `step: 'check'` si rilegge tutto ciò che si è copiato, e i numeri ricominciano da zero.
 * @typedef {{
 *   state: 'running' | 'done' | 'failed', step?: 'copy' | 'check', started_at: number, at: number, files: number, of_files: number, bytes: number, of_bytes: number, code: string | null, [detail: string]: any,
 * }} Copy
 */
/**
 * File che si stanno copiando in Mind da un disco.
 * @typedef {{
 *   id: string, user_id: string, disk: { id: string, title: string, about: string }, state: 'counting' | 'running' | 'done' | 'stopped' | 'failed', found: { files: number, bytes: number }, done: { files: number, bytes: number },
 *   skipped: { already: number, trashed: number, unreadable: number }, current: string | null, left: number | null, error: Reason | null, started_at: number, finished_at: number | null,
 *   folder: { id: string, name: string } | null,
 * }} Import
 */
/** @typedef {'docker' | 'system' | 'off' | 'broken'} Lack perché da qui i dischi non si gestiscono */
/** @typedef {{ held: { files: number, bytes: number, others: number }, read_only: boolean, error_at: number | null, copy: Copy | null, last_backup_at: number | null, nightly_backup: boolean }} Common */
/**
 * @typedef {Common & {
 *   available: true, disks: Disk[], archive: string | null, backup: BackupDisk | null, previous: Previous | null, job: Job | null, import: Import | null, looking: boolean, change: number,
 * }} Storage
 */
/** @typedef {Storage | (Common & { available: false, reason: Lack })} Answer ciò che risponde GET /admin/disks */
/** @typedef {{ available: true, job: Job | null, import: Import | null, looking: boolean, change: number, copy: Copy | null } | { available: false, reason: Lack, copy: Copy | null }} Pulse */
/** @typedef {{ entries: { name: string, kind: 'folder' | 'file', size: number, modified_at: number }[], next: number | null, skipped: number, hidden: number, mind: boolean }} Folder */

/** Un lavoro che va avanti: finché c'è non se ne comincia un altro. */
export const isActive = (/** @type {Job | null} */ job) => job !== null && (job.state === 'running' || job.state === 'switching');
/** Una copia da un disco che va avanti. */
export const isGoing = (/** @type {Import | null | undefined} */ work) => work?.state === 'counting' || work?.state === 'running';
