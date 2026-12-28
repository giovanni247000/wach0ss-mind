import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Computer, sleep, type Drive } from './computer-virtuale.ts';

// La pagina «Dischi» su un computer intero, fatta usare dal di fuori come farebbe un browser. Lo chiama prova-dischi.sh.
//
//   node prova-dischi.ts CARTELLA STORIA

const [work, story] = process.argv.slice(2) as [string, string];
process.env['NODE_TLS_REJECT_UNAUTHORIZED'] = '0'; // il certificato l'ha fatto il server
process.removeAllListeners('warning');

const PASSWORD = 'quattro parole a caso';
const started = Date.now();
const clock = (): string => `${String(Math.floor((Date.now() - started) / 60_000)).padStart(2)}:${String(Math.floor((Date.now() - started) / 1000) % 60).padStart(2, '0')}`;
const say = (text: string): void => console.log(`${clock()}  ${text}`);
const title = (text: string): void => console.log(`\n${clock()}  ######## ${text}\n`);
function check(isTrue: unknown, what: string): asserts isTrue {
  if (!isTrue) throw new Error(`Non va: ${what}`);
  say(`va bene: ${what}`);
}

// ---------------------------------------------------------------- Il server, visto da un browser

let token = '';

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const isRaw = body instanceof Uint8Array;
  const response = await fetch(`https://127.0.0.1:8443/api/v1${path}`, {
    method, signal: AbortSignal.timeout(600_000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(isRaw || body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: isRaw ? (body as unknown as BodyInit) : JSON.stringify(body) }),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, body: response.headers.get('content-type')?.includes('json') ? JSON.parse(bytes.toString()) : bytes };
}

async function ok(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<any> {
  const reply = await call(method, path, body, headers);
  if (reply.status >= 400) throw new Error(`${method} ${path}: ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
}

/** Ciò che arriva a una pagina aperta, finché il server non chiude. */
async function listen(): Promise<string> {
  const response = await fetch('https://127.0.0.1:8443/api/v1/live', { headers: { Authorization: `Bearer ${token}` } });
  let text = '';
  try {
    for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) text += chunk;
  } catch {
    // Il server si è fermato.
  }
  return text;
}

interface Kept {
  id: string;
  name: string;
  sha256: string;
}
const kept: Kept[] = [];
let classId = '';

async function upload(name: string, bytes: Uint8Array): Promise<void> {
  const upload = await ok('POST', '/uploads', { client_ref: randomUUID(), name, size: bytes.length, modified_at: Date.now(), class_ids: [classId], folder_id: null });
  const PIECE = 32 * 1024 * 1024;
  let file: any = null;
  for (let at = 0; at < bytes.length; at += PIECE) {
    ({ file } = await ok('PATCH', `/uploads/${upload.id}`, bytes.subarray(at, at + PIECE), { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(at) }));
  }
  kept.push({ id: file.id, name, sha256: createHash('sha256').update(bytes).digest('hex') });
}

/** Ogni file c'è ancora, con gli stessi byte. */
async function findAll(): Promise<void> {
  for (const { id, name, sha256 } of kept) {
    const bytes = await ok('GET', `/files/${id}/content`);
    if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`Non va: ${name} non è più lui`);
  }
  say(`va bene: ci sono tutti i ${kept.length} file, con gli stessi byte`);
}

async function until<T>(what: string, seconds: number, look: () => Promise<T | null | undefined | false>): Promise<T> {
  const from = Date.now();
  for (;;) {
    const found = await look().catch(() => null);
    if (found) {
      say(`${what}: dopo ${((Date.now() - from) / 1000).toFixed(1)} s`);
      return found;
    }
    if (Date.now() - from > seconds * 1000) throw new Error(`${what}: non in ${seconds} secondi`);
    await sleep(500);
  }
}

// ---------------------------------------------------------------- I dischi

/** Un disco nuovo in un file, grande quanto si vuole: occupa solo ciò che ci si scrive. */
function drive(id: string, size: string, about: Omit<Drive, 'id' | 'file'>, make?: string): Drive {
  const file = join(work, `${id}.img`);
  execFileSync('truncate', ['-s', size, file]);
  // Il contenuto si prepara qui, come se il disco venisse da un altro computer.
  if (make) execFileSync('sudo', ['bash', '-euo', 'pipefail', '-c', `disk=$(losetup --find --show --partscan '${file}'); trap 'umount "$mnt" 2>/dev/null || true; losetup -d "$disk"' EXIT; mnt=$(mktemp -d); ${make}`], { stdio: 'inherit' });
  return { id, file, ...about };
}

/** Una velocità da disco lento: copiare e rileggere durano diversi secondi. */
const REAL = 60e6;
const T7 = (speed?: number): Drive => drive('t7', '1000204886016', { vendor: 'Samsung', model: 'PSSD T7', serial: 'S6WXNS0T14F2A', ...(speed ? { speed } : {}) });
const STICK = (speed?: number): Drive => drive('chiavetta', '61530439680', { vendor: 'SanDisk', model: 'Ultra', serial: '4C530001', isStick: true, ...(speed ? { speed } : {}) },
  `printf 'label: dos\\n,,7\\n' | sfdisk -q "$disk"; partprobe "$disk"; mkfs.exfat -q "$disk"p1; mount "$disk"p1 "$mnt"
   mkdir -p "$mnt/DCIM/100APPLE" "$mnt/Città e caffè"; head -c 3000000 /dev/urandom >"$mnt/DCIM/100APPLE/IMG_0001.JPG"; head -c 70000000 /dev/urandom >"$mnt/Città e caffè/Vacanze è finita.mov"; echo ciao >"$mnt/leggimi.txt"`);

const SECOND = (speed?: number): Drive => drive('secondo', '2000398934016', { vendor: 'WD', model: 'My Passport 2627', serial: '57583332443830', ...(speed ? { speed } : {}) });
/** Il disco di un computer con Windows. */
const WINDOWS = (): Drive => drive('windows', '500107862016', { vendor: 'WD', model: 'Elements 25A2', serial: '575834314138' },
  `printf 'label: gpt\n,100M,U\n,16M,E3C9E316-0B5C-4DB8-817D-F92DF00215AE\n,,EBD0A0A2-B9E5-4433-87C0-68B6B72699C7\n' | sfdisk -q "$disk"; partprobe "$disk"; mkfs.vfat -n SYSTEM "$disk"p1 >/dev/null; mkfs.ntfs -Q -q -L Elements "$disk"p3
   ntfs-3g "$disk"p3 "$mnt"; mkdir -p "$mnt/Windows/System32" "$mnt/Users/Anna/Documents" "$mnt/System Volume Information"; echo x >"$mnt/Windows/System32/ntoskrnl.exe"; echo x >"$mnt/Users/Anna/Documents/Tesi — è finita.docx"; umount "$mnt"`);
/** Una scheda del Raspberry Pi, messa in un lettore. */
const RASPBERRY = (): Drive => drive('raspberry', '31914983424', { vendor: 'Generic', model: 'MassStorageClass', serial: '000000001536', isStick: true },
  `printf 'label: dos\n,512M,c\n,,L\n' | sfdisk -q "$disk"; partprobe "$disk"; mkfs.vfat -n bootfs "$disk"p1 >/dev/null; mkfs.ext4 -q -L rootfs "$disk"p2
   mount "$disk"p1 "$mnt"; echo x >"$mnt/config.txt"; echo x >"$mnt/cmdline.txt"; umount "$mnt"; mount "$disk"p2 "$mnt"; mkdir -p "$mnt/etc" "$mnt/home/pi" "$mnt/usr/lib" "$mnt/var/log"; echo 'ID=debian' >"$mnt/etc/os-release"; echo pi >"$mnt/home/pi/appunti.txt"; umount "$mnt"`);
/** Un nome scritto apposta per far male, e dei file con nomi strani. */
const ODD = (): Drive => drive('strano', '16008609792', { vendor: 'Kingston', model: 'DataTraveler 3.0', serial: 'E0D55EA573', isStick: true },
  // Scritto tra apici semplici: qui la shell non deve capirne nulla.
  `mkfs.ext4 -q -F -L '../../etc/x' "$disk"; mount "$disk" "$mnt"; cd "$mnt"; mkdir 'a b' '<img src=x>'; echo 1 >'a b/riga
a capo.txt'; echo 2 >'$(touch eseguito)'; ln -s /etc/shadow ombra; mkfifo tubo; printf x >"$(printf 'non-utf8-\\377')"; chmod 0 'a b'; cd /; umount "$mnt"`);
const MAC = (): Drive => drive('mac', '250059350016', { vendor: 'LaCie', model: 'Rugged', serial: '00000000d5dd' },
  `printf 'label: gpt\n,,48465300-0000-11AA-AA11-00306543ECAC\n' | sfdisk -q "$disk"; partprobe "$disk"; mkfs.hfsplus -v Archivio "$disk"p1 >/dev/null`);
const LOCKED = (): Drive => drive('cifrato', '128035676160', { vendor: 'Crucial', model: 'X6 SSD', serial: '2117E5A1' },
  `printf 'label: gpt\n,,L\n' | sfdisk -q "$disk"; partprobe "$disk"; printf 'una frase di prova' | cryptsetup luksFormat -q --pbkdf-memory 32768 --pbkdf-force-iterations 4 "$disk"p1 -`);
/** Un volume su più dischi: Ubuntu lo accende da solo, e il disco risulta in uso. */
const VOLUME = (): Drive => drive('volume', '64023257088', { vendor: 'Toshiba', model: 'External USB 3.0', serial: '20150612' },
  `printf 'label: gpt\n,,E6D6D379-F507-44C2-A23C-238F2A3DF928\n' | sfdisk -q "$disk"; partprobe "$disk"; pvcreate -q "$disk"p1 >/dev/null; vgcreate -q vecchio "$disk"p1 >/dev/null; lvcreate -q -L 1G -n dati vecchio >/dev/null; vgchange -q -an vecchio >/dev/null`);
/** In FAT32 le date sono quelle di un orologio appeso al muro: il fuso non c'è scritto. */
const CAMERA = (): Drive => drive('fotocamera', '31914983424', { vendor: 'Lexar', model: 'USB Flash Drive', serial: 'AA00000000001234', isStick: true },
  `printf 'label: dos\n,,c\n' | sfdisk -q "$disk"; partprobe "$disk"; mkfs.vfat -F 32 -n EOS "$disk"p1 >/dev/null; mount -o tz=UTC,utf8=1 "$disk"p1 "$mnt"
   mkdir "$mnt/DCIM"; echo estate >"$mnt/DCIM/IMG_0001.JPG"; echo inverno >"$mnt/DCIM/Città d'inverno.JPG"; touch -d '2024-07-15T14:30:00Z' "$mnt/DCIM/IMG_0001.JPG"; touch -d '2024-01-15T09:10:00Z' "$mnt/DCIM/Città d'inverno.JPG"; umount "$mnt"`);
/** Formattato e basta. */
const EMPTY = (): Drive => drive('pronto', '500107862016', { vendor: 'Samsung', model: 'Portable SSD T5', serial: '1234567F0A1B' },
  `printf 'label: gpt\n,,L\n' | sfdisk -q "$disk"; partprobe "$disk"; mkfs.ext4 -q -L Dati "$disk"p1`);

interface Disks {
  available: boolean;
  disks: any[];
  [key: string]: any;
}
const disks = (): Promise<Disks> => ok('GET', '/admin/disks');

/** L'elenco, quando l'aiutante ha finito di guardare dentro ai dischi. */
const settled = (what: string, isIt: (all: Disks) => unknown = () => true): Promise<Disks> =>
  until(what, 60, async () => {
    const all = await disks();
    return all.available && !all.looking && isIt(all) ? all : null;
  });

const find = (all: Disks, model: string): any => all.disks.find(({ title }) => title.includes(model));
const about = (disk: any): string => `${disk.title} · ${disk.about} · ${disk.uses.join(', ') || 'non usato'} · ${JSON.stringify(disk.contents)} · ${JSON.stringify(disk.can)}`;

/** Entra con la password. */
async function enter(): Promise<void> {
  token = '';
  token = (await ok('POST', '/auth/login', { username: 'prova', password: PASSWORD, device: { name: 'Un altro', platform: 'script' } })).token;
}

/** Segue un lavoro come fa la pagina, anche mentre il server è spento. */
async function follow(during?: (job: any) => Promise<unknown>): Promise<any> {
  let last = '';
  for (const from = Date.now(); Date.now() - from < 900_000; ) {
    const reply = await call('GET', '/admin/disks/pulse').catch(() => null);
    const job = reply?.body?.job;
    const now = job ? `${job.kind}: ${job.state}, ${job.step}${job.resumed ? ', ripreso' : ''} ${job.reason ? JSON.stringify(job.reason) : ''}` : reply ? `${reply.status} ${JSON.stringify(reply.body).slice(0, 200)}` : 'il server non risponde';
    if (now !== last) say(now);
    last = now;
    // Una sessione cominciata mentre sul disco non si poteva scrivere stava solo in memoria: il server è ripartito, e si rientra.
    if (reply?.status === 401) await enter();
    if (job && !['running', 'switching'].includes(job.state)) return job;
    if (job) await during?.(job);
    await sleep(300);
  }
  throw new Error('Il lavoro non finisce mai');
}

const use = async (disk: any, as: string, more: object = {}): Promise<Disks> => ok('POST', `/admin/disks/${disk.id}/use`, { as, mark: disk.mark, erase: disk.can[as].erase ?? false, password: PASSWORD, ...more });

// ---------------------------------------------------------------- Il computer

const pc = new Computer(work);

/** Da quanti secondi è acceso. */
const awake = async (): Promise<number> => Number((await pc.run('cut -d " " -f 1 /proc/uptime', { quiet: true })).trim());
/** Ciò che si collega prima potrebbe esserci stato già all'accensione: se contiene qualcosa, per cancellarlo va staccato e riattaccato. */
const twoMinutes = (): Promise<boolean> => until('sono passati due minuti da quando si è acceso', 140, async () => (await awake()) > 125);

async function install(folder: string): Promise<void> {
  await pc.run(`sudo bash ${folder}/install.sh --si 2>&1 | grep -v ██ | tail -n 12`);
  await until('il server risponde', 60, () => call('GET', '/info').then(({ status }) => status === 200));
}

/** Ciò che install.sh ha messo per i dischi: c'è, ed è scritto in un modo che questa versione di systemd capisce. */
async function checkUnits(): Promise<void> {
  await pc.run('systemctl is-active nass-dischi.socket && systemctl is-enabled nass-dischi-lavoro.service; systemd-analyze verify /etc/systemd/system/nass-dischi.socket /etc/systemd/system/nass-dischi.service /etc/systemd/system/nass-dischi-lavoro.service /etc/systemd/system/nass.service 2>&1 | grep -v "^$" || true; systemctl --version | head -1; uname -r; lsblk --version; node --version || true');
}

async function configure(): Promise<void> {
  const code = (await pc.run("sudo nass codice | sed -n 's/.*codice di configurazione  //p'", { quiet: true })).trim();
  const first = await ok('POST', '/setup', { setup_code: code, server_name: 'Prova', display_name: 'Prova', username: 'prova', password: PASSWORD, starter_classes: true, device: { name: 'Prova', platform: 'script' } });
  token = first.token;
  classId = (await ok('GET', '/admin/classes')).items.find(({ name }: { name: string }) => name === 'Foto').id;
  for (let i = 0; i < 25; i++) await upload(`Piccolo ${i}.bin`, randomBytes(1000 + i * 40_000));
  for (let i = 0; i < 3; i++) await upload(`Grande ${i}.bin`, randomBytes(150_000_000));
  say(`caricati ${kept.length} file`);
}

/** Un computer con dei file. `from`: la versione da cui si parte; con quella pubblicata poi si aggiorna, come farà chi ha già Mind. `meanwhile`: ciò che ha fatto prima di aggiornare. */
async function begin(from: 'pubblicata' | 'nuova' = 'nuova', meanwhile?: () => Promise<void>): Promise<void> {
  title('Un computer nuovo');
  await Computer.prepare(work, readFileSync(join(work, 'chiave.pub'), 'utf8'));
  await pc.boot();
  await pc.run('head -2 /etc/os-release; lsblk');
  await pc.send('.', 'nuova');
  if (from === 'pubblicata') {
    title('La versione pubblicata, con dei file');
    // Con i «backports» in Debian 12 non si installava.
    await pc.run("sudo sed -i 's/ bookworm-backports//' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true");
    await pc.send(join(work, 'pubblicata'), 'pubblicata');
    await install('pubblicata');
    await configure();
    await meanwhile?.();
    title("L'aggiornamento");
    await install('nuova');
  } else {
    title('Mind, con dei file');
    await install('nuova');
    await configure();
  }
  await checkUnits();
  await findAll();
}

// ---------------------------------------------------------------- Le storie

/** Un disco appena collegato, come lo mostra la pagina. */
async function seeing(one: Drive): Promise<any> {
  const isIt = ({ serial }: any): boolean => serial && one.serial.endsWith(serial);
  const disk = (await settled(`si vede ${one.model}`, ({ disks }) => disks.find(isIt))).disks.find(isIt);
  say(about(disk));
  say(JSON.stringify(disk.parts));
  return disk;
}
/** Come `seeing`; se a questo computer manca qualcosa per leggerlo, si aggiunge senza riavviare nulla e il disco si ricollega. */
async function readable(one: Drive): Promise<any> {
  await pc.plug(one);
  const disk = await seeing(one);
  const why = disk.contents?.why;
  const lacking = why === 'program' ? 'ntfs-3g' : why === 'format' ? 'linux-modules-extra-$(uname -r)' : null;
  if (!lacking) return disk;
  say(`manca ${lacking}`);
  await pc.run(`sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${lacking} >/dev/null`);
  await pc.yank(one);
  await pc.plug(one);
  return await seeing(one);
}

/** Il disco dei file dà un errore grave: ext4 smette di scriverci, e con certi kernel anche di leggere, finché non lo si ricollega. */
async function strike(point: string): Promise<void> {
  await pc.run(`echo 1 | sudo tee "/sys/fs/ext4/$(basename "$(findmnt -nro SOURCE ${point})")/trigger_fs_error" >/dev/null; findmnt ${point}; sudo touch ${point}/nass/prova 2>&1 || true`);
}

/** Dopo un errore grave non c'è nulla da fare a mano: Mind se ne accorge, il disco si controlla e si ricollega, e chi amministra lo sa. */
async function recover(point: string): Promise<number> {
  const since = Date.now();
  const heard = listen();
  await sleep(500);
  await strike(point);
  const sent = await call('POST', '/uploads', { client_ref: randomUUID(), name: 'Non ci sta.bin', size: 3, modified_at: Date.now(), class_ids: [classId], folder_id: null });
  check(sent.status === 500 && sent.body.error.message === 'Il disco del server dà errori. Avvisa subito chi lo amministra.', 'chi carica un file sa che cosa non va');
  await until('il server se ne accorge, e si ferma', 20, async () => (await call('GET', '/info').catch(() => null)) === null);
  check((await heard).includes('"away":"disk_error"'), 'prima di fermarsi lo ha detto a chi guardava la pagina');
  const back = await until('torna da solo', 90, () => disks());
  await pc.run(`systemctl show -p ActiveState,SubState,NRestarts nass; sudo journalctl -b -u nass -u 'systemd-fsck@*' --since '-3 min' -n 30 --no-pager -o cat | cut -c1-300; findmnt ${point}; ls -la /run/nass-errore`);
  check(!back.read_only && Math.abs(back.error_at - since) < 60_000, 'ci si può scrivere di nuovo, e chi amministra sa che cosa è successo');
  const count = await pc.run(`cat "/sys/fs/ext4/$(basename "$(findmnt -nro SOURCE ${point})")/errors_count"`, { quiet: true });
  check(count.trim() === '0', 'il disco è stato controllato');
  await findAll();
  await upload(`Dopo l'errore ${kept.length}.bin`, randomBytes(2_000_000));
  return back.error_at;
}

/** Un disco preparato dal terminale, con i passi della guida. */
async function byHand(drive: Drive, folder: string, options: string): Promise<void> {
  await pc.plug(drive);
  await until('il computer vede il disco', 20, async () => (await pc.run('lsblk -dno SERIAL', { quiet: true })).includes(drive.serial));
  await pc.run(`disk=/dev/$(lsblk -dno NAME,SERIAL | awk '/${drive.serial}/ { print $1 }'); set -x
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq parted >/dev/null
    sudo parted --script "$disk" mklabel gpt mkpart nass ext4 0% 100%; sudo udevadm settle
    sudo mkfs.ext4 -q -L nass "$disk"1
    sudo mkdir -p ${folder}
    echo "UUID=$(sudo blkid -s UUID -o value "$disk"1)  ${folder}  ext4  ${options}  0  2" | sudo tee -a /etc/fstab
    sudo systemctl daemon-reload; sudo mount -a; findmnt ${folder}`);
}

/** Ciò che fa il desktop di Raspberry Pi OS: apre da solo, una volta, ciò che si collega. Quello che udisks dice di non guardare no. */
const DESKTOP = `#!/bin/bash
declare -A seen
while sleep 0.3; do
  here=$(lsblk -nrpo NAME,FSTYPE,UUID | awk '$1 ~ /^\\/dev\\/sd/ && NF == 3 { print $1 "|" $3 }')
  for key in "\${!seen[@]}"; do grep -qxF "$key" <<<"$here" || unset 'seen[$key]'; done
  for key in $here; do
    [ "\${seen[$key]:-}" != aperto ] || continue
    about=$(udisksctl info -b "\${key%%|*}" 2>/dev/null)
    grep -q "IdUUID: *\${key#*|}$" <<<"$about" || continue
    if grep -q 'HintIgnore: *true' <<<"$about"; then
      [ -n "\${seen[$key]:-}" ] || echo "Lascia stare $key"
      seen[$key]=ignorato
    else
      seen[$key]=aperto
      if grep -q 'UDisks2.Filesystem:' <<<"$about"; then udisksctl mount -b "\${key%%|*}" 2>&1; fi
    fi
  done
done
`;

const STORIES: Record<string, () => Promise<void>> = {
  /** Il caso di tutti: si collega un disco nuovo, e ci si mettono i file. */
  async sposta() {
    await begin('pubblicata');
    title('Si collega un disco nuovo');
    const before = await settled('la pagina vede i dischi');
    before.disks.forEach((disk) => say(about(disk)));
    check(before.disks.length === 1 && before.disks[0].uses.includes('system') && before.disks[0].uses.includes('archive'), "c'è solo il disco del sistema, con i file di Mind");
    const t7 = T7();
    await pc.plug(t7);
    const seen = find(await settled('si vede il disco nuovo', (all) => find(all, 'T7')), 'T7');
    say(about(seen));
    check(seen.contents.state === 'blank' && seen.can.archive.ok && seen.can.archive.erase && seen.can.eject.ok, 'è vuoto, e ci si possono mettere i file');

    title('I file di Mind ci si spostano');
    check((await use(seen, 'archive', { erase: true, password: 'sbagliata' }).then(() => null, (error) => String(error)))?.includes('invalid_credentials'), 'con la password sbagliata non succede nulla');
    await use(seen, 'archive');
    let isArrived = false;
    const job = await follow(async ({ step }) => {
      if (step !== 'copy' || isArrived) return;
      isArrived = true;
      await upload('Arrivato intanto.bin', randomBytes(3_000_000));
    });
    check(job.state === 'done', 'il lavoro è finito bene');
    await findAll();
    await pc.run('findmnt -t ext4,fuse.lxcfs -o TARGET,SOURCE,OPTIONS; sudo grep -v "^#" /etc/nass/nass.env; sudo ls -la /mnt/*/ /mnt/*/nass; sudo nass stato; ls /etc/systemd/system /etc/systemd/system/nass.service.d; cat /etc/systemd/system/mnt-*.mount /etc/systemd/system/nass.service.d/*');
    const after = await settled('la pagina è aggiornata', (all) => find(all, 'T7')?.uses.includes('archive'));
    check(after.previous?.can.ok, 'i file di prima ci sono ancora, e si possono eliminare');

    title('Si eliminano i file di prima');
    await ok('DELETE', '/admin/disks/previous', { password: PASSWORD });
    check((await follow()).state === 'done', 'eliminati');
    check(!(await settled('la pagina lo sa')).previous, 'non se ne parla più');
    await pc.run('sudo ls -la /var/lib/nass; systemctl is-active nass nass-dischi-lavoro; systemctl --failed --no-pager');

    title('Un altro aggiornamento, con i file sul disco nuovo');
    await install('nuova');
    await findAll();

    title('Il computer si riavvia');
    await pc.restart();
    await until('il server risponde', 60, () => call('GET', '/info').then(({ status }) => status === 200));
    await findAll();

    title('Il disco dei file si strappa, e si rimette');
    const heard = listen();
    await sleep(500);
    await pc.yank(t7);
    await until('il server se ne accorge, e si ferma', 15, async () => (await call('GET', '/info').catch(() => null)) === null);
    check((await heard).includes('"away":"disk"'), 'prima di fermarsi lo ha detto a chi guardava la pagina');
    await sleep(15_000);
    say(`intanto: ${(await pc.run('systemctl show -p ActiveState,SubState,ExecMainStatus nass | tr "\\n" " "; findmnt /mnt/mind-* || true', { quiet: true })).trim()}`);
    await pc.plug(t7);
    await until('torna da solo', 60, () => call('GET', `/files/${kept[0]!.id}`).then(({ status }) => status === 200));
    await findAll();

    title('Manca la corrente');
    await pc.cut();
    await pc.boot([t7]);
    await until('il server risponde', 60, () => call('GET', '/info').then(({ status }) => status === 200));
    await findAll();
    await pc.run('systemctl --failed --no-pager; sudo journalctl -b -p warning --no-pager -o cat -u nass -u nass-dischi -u nass-dischi-lavoro | tail -20');
  },

  /** Chi ha già preparato un disco a mano, come dice la guida: aggiorna, e da lì in poi usa la pagina. */
  async amano() {
    const [t7, second] = [T7(), SECOND()];
    await begin('pubblicata', async () => {
      title('Un disco preparato a mano');
      // La riga della prima guida: oggi c'è anche errors=remount-ro.
      await byHand(t7, '/mnt/disco', 'defaults,noatime,nofail,x-systemd.device-timeout=30');
      await pc.run(`sudo systemctl stop nass
        sudo cp -aT /var/lib/nass /mnt/disco/nass
        sudo /opt/nass/deploy/install.sh --si --dati /mnt/disco/nass 2>&1 | grep -v ██ | tail -n 8`);
      await until('il server risponde', 60, () => call('GET', '/info').then(({ status }) => status === 200));
      await findAll();
    });
    const before = await settled('la pagina vede i dischi', (all) => find(all, 'T7'));
    before.disks.forEach((disk) => say(about(disk)));
    say(JSON.stringify({ ...before, disks: undefined }));
    const mine = find(before, 'T7');
    check(mine.uses.includes('archive') && mine.id === before.archive && !before.disks.find(({ uses }) => uses.includes('system')).uses.includes('archive'), 'i file di Mind sono sul disco preparato a mano');
    check(!mine.can.erase.ok && !mine.can.eject.ok, 'non si cancella e non si scollega');

    title('Si strappa, e si rimette');
    await pc.yank(t7);
    await until('il server se ne accorge, e si ferma', 15, async () => (await call('GET', '/info').catch(() => null)) === null);
    await sleep(12_000);
    await pc.plug(t7);
    await until('torna da solo', 60, () => call('GET', `/files/${kept[0]!.id}`).then(({ status }) => status === 200));
    await findAll();

    title('Dà un errore grave, e per la riga della prima guida non è un motivo per fermarsi');
    const since = Date.now();
    await strike('/mnt/disco');
    const warned = await until('chi amministra lo sa', 20, async () => {
      const all = await disks();
      return all.error_at ? all : null;
    });
    check(!warned.read_only && Math.abs(warned.error_at - since) < 60_000, 'Mind va avanti, e dice quando è successo');
    await upload('Dopo il primo errore.bin', randomBytes(2_000_000));
    await findAll();

    title('Con la riga di adesso si ferma, e il disco si controlla');
    await pc.run("sudo sed -i 's/defaults,noatime,nofail/defaults,noatime,errors=remount-ro,nofail/' /etc/fstab; sudo systemctl daemon-reload; sudo mount -o remount /mnt/disco; findmnt /mnt/disco");
    await recover('/mnt/disco');

    title('Dalla pagina, su un disco più grande');
    await pc.plug(second);
    await use(find(await settled('si vede il disco nuovo', (all) => find(all, 'Passport')), 'Passport'), 'archive');
    check((await follow()).state === 'done', 'il lavoro è finito bene');
    await findAll();
    const after = await settled('la pagina è aggiornata', (all) => find(all, 'Passport')?.uses.includes('archive'));
    after.disks.forEach((disk) => say(about(disk)));
    await ok('DELETE', '/admin/disks/previous', { password: PASSWORD });
    check((await follow()).state === 'done', 'i file di prima sono eliminati');
    await pc.run('sudo ls -la /mnt/disco /mnt/disco/nass 2>&1 || true; sudo grep -v "^#" /etc/nass/nass.env; cat /etc/systemd/system/nass.service.d/*; tail -2 /etc/fstab');

    title('Un altro aggiornamento, e un riavvio senza il disco vecchio');
    await install('nuova');
    await findAll();
    await pc.yank(t7);
    await pc.restart();
    await until('il server risponde', 120, () => call('GET', '/info').then(({ status }) => status === 200));
    await findAll();
    await pc.run('findmnt -l | grep -e mind -e disco || true; systemctl --failed --no-pager; sudo nass stato');
  },

  /** Dischi preparati a mano: quando tornano il sistema a volte se ne dimentica, e per loro non c'è la regola che lo impedisce. Strappati o senza corrente, Mind si riaccende sempre. */
  async torna() {
    const drives = [T7(REAL), SECOND(REAL)];
    const quiet = { quiet: true };
    await begin();
    title('Un disco per i file e uno per le copie, preparati a mano');
    for (const [i, drive] of drives.entries()) await byHand(drive, ['/mnt/disco', '/mnt/copia'][i]!, 'defaults,noatime,errors=remount-ro,nofail,x-systemd.device-timeout=30');
    await pc.run('sudo systemctl stop nass; sudo cp -aT /var/lib/nass /mnt/disco/nass; sudo /opt/nass/deploy/install.sh --si --dati /mnt/disco/nass --copia /mnt/copia/nass 2>&1 | grep -v ██ | tail -n 12');
    const answers = (): Promise<boolean> => call('GET', '/info').then(({ status }) => status === 200, () => false);
    await until('il server risponde', 60, answers);
    await findAll();
    let forgotten = 0;
    for (let round = 0; round < 9; round++) {
      const [isCut, wait] = [round % 3 === 2, 1000 + ((round * 137) % 1500)];
      title(`${round + 1}. ${isCut ? 'Manca la corrente' : 'Si strappano i due dischi'} mentre ci si scrive, dopo ${wait} ms`);
      const since = (await pc.run("date '+%F %T'", quiet)).trim();
      await pc.run('sudo systemctl start --no-block nass-copia', quiet);
      let isOver = false;
      const writing = (async () => {
        for (let i = 0; !isOver; i++) await upload(`Giro ${round + 1}, ${i}.bin`, randomBytes(400_000));
      })().catch(() => {});
      await sleep(wait);
      if (isCut) {
        await pc.cut();
        isOver = true;
        await writing;
        await pc.boot(drives);
      } else {
        for (const drive of drives) await pc.yank(drive);
        await until('il server si ferma', 30, async () => !(await answers()));
        isOver = true;
        await writing;
        await sleep(round % 2 ? 500 : 7000);
        for (const drive of drives) await pc.plug(drive);
      }
      await until('il server torna da solo', 180, answers);
      await findAll();
      const result = await pc.run('sudo systemctl start nass-copia; systemctl show -p Result,ExecMainStatus nass-copia; findmnt -no TARGET,SOURCE /mnt/disco; findmnt -no TARGET,SOURCE /mnt/copia', quiet).catch(String);
      const rescued = Number(await pc.run(`sudo journalctl --since '${since}' -u nass -u nass-copia --no-pager -o cat | grep -c 'non riconosceva' || true`, quiet));
      forgotten += rescued;
      say(`${result.trim().replace(/\n/g, ', ')}; dischi che il sistema non riconosceva: ${rescued}`);
      if (!result.includes('ExecMainStatus=0')) await pc.run(`sudo journalctl --since '${since}' -u nass-copia -u nass-copia-ritorno -u mnt-copia.mount -u 'systemd-fsck@*' --no-pager -o short-precise | tail -60; ls -l /dev/disk/by-uuid; lsblk -f`);
      check(result.includes('ExecMainStatus=0'), 'e la copia si fa');
    }
    await pc.run('sudo nass controlla /mnt/copia/nass --sha256');
    say(`Dischi che il sistema non riconosceva, in tutto: ${forgotten}`);
  },

  /** I comandi da terminale, mentre si strappa un disco su cui lavorano: non devono finire senza ciò che manca, e ripetuti arrivano in fondo. */
  async comandi() {
    const [t7, second] = [T7(REAL), SECOND(REAL)];
    const quiet = { quiet: true };
    await begin();
    title('I file su un disco e la copia su un altro, preparati a mano');
    for (const [drive, folder] of [[t7, '/mnt/disco'], [second, '/mnt/copia']] as const) await byHand(drive, folder, 'defaults,noatime,errors=remount-ro,nofail,x-systemd.device-timeout=30');
    await pc.run('sudo systemctl stop nass; sudo cp -aT /var/lib/nass /mnt/disco/nass; sudo /opt/nass/deploy/install.sh --si --dati /mnt/disco/nass --copia /mnt/copia/nass 2>&1 | grep -v ██ | tail -n 12; sudo systemctl start nass-copia');
    const answers = (): Promise<boolean> => call('GET', '/info').then(({ status }) => status === 200, () => false);
    await until('il server risponde', 60, answers);

    /** Strappa il disco mentre il comando lavora, e poi lo ricollega. `grows`: la cartella che cresce; senza, il comando legge soltanto. */
    const torn = async (command: string, drive: Drive, why: string, grows?: string): Promise<void> => {
      title(`Si strappa il disco ${drive.model} durante «nass ${command}»`);
      const size = async (): Promise<number> => Number(await pc.run(`sudo du -sb ${grows} 2>/dev/null | cut -f 1`, quiet));
      // Ciò che sta già in memoria si copierebbe in un istante.
      await pc.run('sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null', quiet);
      const before = grows ? await size() : 0;
      const ended = pc.run(`sudo nass ${command} 2>&1; echo "uscita $?"`);
      if (grows) await until('sta scrivendo', 60, async () => (await size()) > before + 60e6);
      else await sleep(3000);
      await pc.yank(drive);
      const said = await ended;
      check(said.includes(`${why} si è staccato. Ricollegalo e ripeti il comando`) && !said.includes('uscita 0'), 'si ferma, e dice perché');
      const strays = await pc.run('for one in /mnt/disco /mnt/copia; do mountpoint -q $one || sudo find $one -type f; done', quiet);
      check(!strays.trim(), 'e sul disco del sistema non è finito nulla');
      await pc.plug(drive);
      // Sotto quello tornato può esserci ancora il collegamento di prima: conta l'ultimo, e che si legga.
      await until('il disco è di nuovo al suo posto', 60, async () => {
        const places = await pc.run('sudo mount -a; for one in /mnt/disco /mnt/copia; do findmnt -no SOURCE $one | tail -n 1; ls $one >/dev/null; done', quiet);
        return places.split('\n').filter((line) => line.startsWith('/dev/')).length === 2;
      });
    };

    await torn('esporta /mnt/copia/esportati', second, 'Il disco di /mnt/copia/esportati', '/mnt/copia/esportati');
    await torn('controlla /mnt/copia/nass --sha256', second, 'Il disco di /mnt/copia/nass');
    for (let i = 0; i < 3; i++) await upload(`Dopo la copia ${i}.bin`, randomBytes(150_000_000));
    // Il disco può essere di nuovo al suo posto prima che il server si accorga che è mancato: per un attimo risponde ancora quello di prima.
    const running = (): Promise<string> => pc.run('systemctl show -p MainPID nass', quiet);
    const before = await running();
    await torn('copia /mnt/copia/nass', t7, 'Il disco dei file di Mind, in /mnt/disco/nass,', '/mnt/copia/nass');
    await until('il server torna da solo', 180, async () => (await running()) !== before && answers());
    await findAll();
    await pc.run('sudo nass copia /mnt/copia/nass && sudo nass controlla /mnt/copia/nass --sha256');

    title('I file non ci sono più: si rimette la copia');
    await pc.run('sudo systemctl stop nass; sudo mv /mnt/disco/nass /mnt/disco/rotto');
    await torn('ripristina /mnt/copia/nass', second, 'Il disco della copia in /mnt/copia/nass', '/mnt/disco/nass');
    await torn('ripristina /mnt/copia/nass', t7, 'Il disco di /mnt/disco/nass', '/mnt/disco/nass');
    // Appena torna un disco parte da sola anche la copia, che si accorge subito di non avere niente da copiare: se è in corso, il comando chiede di ripeterlo.
    await until('la copia è rimessa', 300, async () => {
      const said = await pc.run('sudo nass ripristina /mnt/copia/nass 2>&1; echo "uscita $?"');
      check(/uscita 0|sta facendo la copia di sicurezza/.test(said), 'arriva in fondo, o chiede di riprovare');
      return said.includes('uscita 0');
    });
    await until('il server risponde', 60, answers);
    await findAll();
    await pc.run('sudo nass controlla --sha256; sudo nass stato; systemctl --failed --no-pager');
  },

  /** Che cosa si capisce di un disco che viene da altrove. */
  async contenuti() {
    await begin();
    const all = { STICK: STICK(), WINDOWS: WINDOWS(), RASPBERRY: RASPBERRY(), ODD: ODD(), MAC: MAC(), LOCKED: LOCKED(), VOLUME: VOLUME(), EMPTY: EMPTY(), T7: T7() };
    const known: Record<string, any> = {};
    if ((await awake()) < 100) {
      title('Collegata nei primi due minuti, come se ci fosse già');
      await pc.plug(all.STICK);
      const early = await seeing(all.STICK);
      check(early.can.erase.code === 'replug', 'per cancellarla va staccata e riattaccata');
      await pc.yank(all.STICK);
    }
    await twoMinutes();
    title('Un disco alla volta');
    for (const [name, one] of Object.entries(all)) known[name] = await readable(one);
    await pc.run('lsblk -o NAME,SIZE,TYPE,FSTYPE,LABEL,MOUNTPOINT,TRAN,RM,RO,SERIAL,VENDOR,MODEL; findmnt -l | grep -e sd -e mind || true; sudo journalctl -b -u nass-dischi --no-pager -o cat | tail -40');
    const { STICK: stick, WINDOWS: windows, RASPBERRY: raspberry, ODD: odd, MAC: mac, LOCKED: locked, VOLUME: volume, EMPTY: empty, T7: t7 } = known;
    check(stick.contents.names.includes('Città e caffè') && stick.kind === 'stick' && !stick.can.backup.erase, 'la chiavetta, con le lettere accentate');
    check(windows.contents.system === 'windows' && windows.contents.state === 'files', 'il disco di Windows');
    check(raspberry.contents.system === 'raspberry', 'la scheda del Raspberry');
    check(odd.contents.state === 'files' && odd.can.eject.ok, 'il disco con i nomi strani');
    check(mac.contents.state === 'unreadable' || mac.contents.state === 'empty', 'il disco di un Mac');
    check(locked.contents.why === 'encrypted' && locked.can.archive.erase, 'il disco cifrato');
    check(volume.contents ? volume.contents.why === 'volume' : volume.uses.includes('other') && volume.can.erase.code === 'used', 'il volume su più dischi');
    check(empty.contents.state === 'empty' && empty.can.archive.ok && !empty.can.archive.erase, 'il disco già pronto si usa senza cancellarlo');
    check(t7.contents.state === 'blank', 'il disco nuovo');

    title('Un programma sta usando un disco intero, come una macchina virtuale');
    const held = `/dev/$(lsblk -dno NAME,SERIAL | awk '/${all.T7.serial}/ { print $1 }')`;
    await pc.run(`sudo systemd-run --quiet --unit=prova-tiene bash -c "exec sleep 600 <>${held}"`);
    const taken = find(await settled('risulta in uso', (now) => find(now, 'T7')?.uses.includes('other')), 'T7');
    check(taken.can.erase.code === 'used' && !taken.can.archive.ok && !taken.can.eject.ok, 'non si cancella e non si scollega');
    await pc.run('sudo systemctl stop prova-tiene');
    await settled('torna libero', (now) => find(now, 'T7')?.can.archive.ok);

    title('Si sfoglia');
    const folder = (part: string, ...path: string[]): Promise<any> => ok('GET', `/admin/disks/files?${new URLSearchParams([['part', part], ...path.map((name) => ['path', name] as [string, string])])}`);
    say(JSON.stringify(await folder(stick.parts[0].id, 'Città e caffè')));
    say(JSON.stringify(await folder(windows.parts.at(-1).id, 'Users', 'Anna', 'Documents')));
    const top = await folder(odd.parts[0].id);
    say(JSON.stringify(top));
    check(!top.entries.some(({ name }: { name: string }) => ['ombra', 'tubo', 'eseguito'].includes(name)), 'i collegamenti e le cose che non sono file non si vedono, e nessun nome è stato eseguito');
    const wrong = await call('GET', `/admin/disks/files?${new URLSearchParams([['part', odd.parts[0].id], ['path', '..'], ['path', 'etc']])}`);
    check(wrong.status >= 400, `fuori dal disco non si esce: ${wrong.status} ${JSON.stringify(wrong.body)}`);

    title('Si scollegano tutti');
    for (const [name, one] of Object.entries(all)) {
      const reply = await call('POST', `/admin/disks/${known[name].id}/eject`);
      say(`${one.model}: ${reply.status} ${reply.status === 200 ? 'si può staccare' : JSON.stringify(reply.body.error?.details)}`);
      if (reply.status === 200) {
        check(!find(await disks(), one.model), `${one.model} nella pagina non c'è più`);
        const mounted = await pc.run(`lsblk -n -o SERIAL,MOUNTPOINT | awk '/${one.serial}/ { isIn = 1; next } /^[^ ]/ { isIn = 0 } isIn && /\\// { print }'`, { quiet: true });
        check(!mounted.trim(), 'e non è collegato da nessuna parte');
      }
      await pc.yank(one);
    }
    await pc.run('lsblk; findmnt -l | grep -e sd -e mind || true; systemctl --failed --no-pager; ls -la /run/nass-dischi /mnt || true');
    check((await settled('sono andati via tutti', ({ disks }) => disks.length === 1)).disks.length === 1, 'resta il disco del sistema');

    title('Una chiavetta con dei file si cancella solo appena collegata');
    await pc.plug(all.STICK);
    const again = find(await settled('si vede di nuovo', (now) => find(now, 'Ultra')), 'Ultra');
    check(again.id !== stick.id && again.key === stick.key, 'è un collegamento nuovo, ma il disco è lo stesso');
    check((await call('POST', `/admin/disks/${stick.id}/use`, { as: 'archive', mark: stick.mark, erase: true, password: PASSWORD })).body.error?.details?.code === 'changed', 'una conferma vecchia non cancella nulla');
    await use(again, 'archive', { erase: true });
    check((await follow()).state === 'done', 'cancellata, e ora ci stanno i file');
    await findAll();
  },

  /** I file di una chiavetta si copiano in Mind. */
  async importa() {
    await begin();
    const stick = STICK(REAL);
    const imported = async (when: string): Promise<any> => {
      const all = await until(when, 300, async () => {
        const { import: it } = await ok('GET', '/admin/disks/pulse');
        return it && !['counting', 'running'].includes(it.state) ? it : null;
      });
      say(JSON.stringify(all));
      return all;
    };
    title('Tutto ciò che c\'è su una chiavetta');
    const seen = await readable(stick);
    const order = { part: seen.parts[0].id, path: [], names: null, class_ids: [classId] };
    await ok('POST', '/admin/disks/import', order);
    const busy = await call('POST', `/admin/disks/${seen.id}/eject`);
    check(busy.status === 409 && busy.body.error.details.by === 'import', 'mentre si copia non si scollega');
    const first = await imported('i file sono copiati');
    check(first.state === 'done' && first.done.files === 3 && !first.skipped.unreadable && first.folder, 'tre file');

    title('Sono proprio quelli, ognuno nella sua cartella');
    const [folders, files] = [(await ok('GET', '/folders')).items, (await ok('GET', '/files?sort=created&limit=50')).items];
    const pathOf = (id: string | null): string => {
      const folder = folders.find((folder: any) => folder.id === id);
      return folder ? `${pathOf(folder.parent_id)}/${folder.name}` : '';
    };
    const arrived = new Map<string, [path: string, at: number]>();
    for (const { id, name, folder_id, modified_at, class_ids } of files.filter(({ folder_id }: any) => folder_id)) {
      arrived.set(createHash('sha256').update(await ok('GET', `/files/${id}/content`)).digest('hex'), [`${pathOf(folder_id)}/${name}`, modified_at]);
      say(`${pathOf(folder_id)}/${name}, ${new Date(modified_at).toISOString()}, ${class_ids.length} classi`);
    }
    const there = (await pc.run(`disk=/dev/$(lsblk -dno NAME,SERIAL | awk '/${stick.serial}/ { print $1 }'); sudo mkdir -p /tmp/occhiata; sudo mount -o ro "$disk"1 /tmp/occhiata; sudo sh -c "cd /tmp/occhiata && find . -type f -printf '%T@ ' -exec sha256sum {} \\;"; sudo umount /tmp/occhiata`)).trim().split('\n');
    check(there.length === 3 && there.every((line) => {
      const [, at, sha, path] = /^([\d.]+) ([0-9a-f]{64}) [ *]\.(\/.*)$/.exec(line)!;
      const [mine, when] = arrived.get(sha!) ?? [];
      return mine === `/SanDisk Ultra${path}` && Math.abs(when! - Number(at) * 1000) < 2;
    }), 'gli stessi byte, con gli stessi nomi, nelle stesse cartelle, e la data di prima');

    title('Rifarlo non fa doppioni');
    await ok('DELETE', '/admin/disks/import');
    await ok('POST', '/admin/disks/import', order);
    const second = await imported('finita di nuovo');
    check(second.state === 'done' && second.done.files === 0 && second.skipped.already === 3, 'c\'erano già tutti');

    title('Si strappa mentre si copia');
    await pc.yank(stick);
    // Dentro, un video che ci mette un po'.
    execFileSync('sudo', ['bash', '-euo', 'pipefail', '-c', `disk=$(losetup --find --show --partscan '${stick.file}'); mnt=$(mktemp -d); mount "$disk"p1 "$mnt"; head -c 600000000 /dev/urandom >"$mnt/DCIM/100APPLE/Lungo.mov"; echo dopo >"$mnt/DCIM/100APPLE/Z dopo.txt"; umount "$mnt"; losetup -d "$disk"`], { stdio: 'inherit' });
    await pc.plug(stick);
    const again = find(await settled('si vede di nuovo', (all) => find(all, 'Ultra')), 'Ultra');
    const chosen = { part: again.parts[0].id, path: ['DCIM'], names: ['100APPLE'], class_ids: [classId] };
    await ok('POST', '/admin/disks/import', chosen);
    await until('sta copiando il video', 60, async () => (await ok('GET', '/admin/disks/pulse')).import?.current?.endsWith('/Lungo.mov'));
    await sleep(2500);
    await pc.yank(stick);
    const broken = await imported('se ne accorge');
    check(broken.state === 'failed' && broken.error.code === 'unplugged', 'dice che la chiavetta è stata staccata');
    await findAll();
    await pc.plug(stick);
    const back = find(await settled('si vede di nuovo', (all) => find(all, 'Ultra')), 'Ultra');
    await ok('DELETE', '/admin/disks/import');
    await ok('POST', '/admin/disks/import', { ...chosen, part: back.parts[0].id });
    const third = await imported('riprovando finisce');
    check(third.state === 'done' && third.done.files === 2 && third.skipped.already === 1, 'copia solo ciò che mancava');

    title('Le date di una fotocamera');
    const camera = CAMERA();
    await pc.plug(camera);
    const shots = await seeing(camera);
    const zone = { 'Time-Zone': 'Europe/Zurich' };
    const inside = await ok('GET', `/admin/disks/files?${new URLSearchParams([['part', shots.parts[0].id], ['path', 'DCIM']])}`, undefined, zone);
    say(JSON.stringify(inside.entries));
    const summer = Date.parse('2024-07-15T12:30:00Z');
    check(inside.entries.find(({ name }: any) => name === 'IMG_0001.JPG').modified_at === summer, 'le 14:30 di luglio in Svizzera');
    await ok('DELETE', '/admin/disks/import');
    await ok('POST', '/admin/disks/import', { part: shots.parts[0].id, path: [], names: ['DCIM'], class_ids: [classId] }, zone);
    check((await imported('le foto sono copiate')).done.files === 2, 'due foto');
    const dates = new Map((await ok('GET', '/files?sort=created&limit=2')).items.map(({ name, modified_at }: any) => [name, modified_at]));
    check(dates.get('IMG_0001.JPG') === summer && dates.get("Città d'inverno.JPG") === Date.parse('2024-01-15T08:10:00Z'), 'con la data giusta, d\'estate e d\'inverno');
    await ok('POST', `/admin/disks/${shots.id}/eject`);
    await pc.yank(camera);

    title('Mind si riavvia mentre si copia');
    await ok('DELETE', '/admin/disks/import');
    const [{ id }] = (await ok('GET', '/files?query=Lungo')).items;
    await ok('DELETE', `/files/${id}`);
    await ok('POST', '/files/batch', { op: 'purge', ids: [id] });
    await ok('POST', '/admin/disks/import', { ...chosen, part: back.parts[0].id });
    await sleep(1500);
    await pc.run('sudo systemctl restart nass');
    await until('il server risponde', 60, () => call('GET', '/info').then(({ status }) => status === 200));
    await findAll();
    check((await ok('POST', `/admin/disks/${back.id}/eject`)).available, 'la chiavetta si scollega');
    await pc.yank(stick);
    await pc.run('sudo journalctl -b -u nass -u nass-dischi --no-pager -o cat | tail -40; systemctl --failed --no-pager');
  },

  /** Con il desktop di Raspberry Pi OS ciò che si collega si apre da solo, in /media o, nei sistemi più nuovi, in /run/media: la pagina ci deve andare d'accordo. */
  async desktop() {
    const quiet = { quiet: true };
    await begin();
    const stick = STICK();
    await readable(stick);
    await pc.yank(stick);
    title('Un desktop che apre da solo ciò che si collega');
    await pc.run('sudo tee /usr/local/bin/desktop >/dev/null; sudo chmod +x /usr/local/bin/desktop', { input: DESKTOP });
    await pc.run(`sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends udisks2 polkitd >/dev/null
      echo 'polkit.addRule(function (action, subject) { if (action.id.indexOf("org.freedesktop.udisks2.") === 0 && subject.user === "prova") return polkit.Result.YES; });' | sudo tee /etc/polkit-1/rules.d/50-desktop.rules >/dev/null
      printf '[Unit]\\nAfter=udisks2.service\\n[Service]\\nUser=prova\\nExecStart=/usr/local/bin/desktop\\nRestart=always\\n[Install]\\nWantedBy=multi-user.target\\n' | sudo tee /etc/systemd/system/desktop.service >/dev/null
      sudo systemctl enable -q --now desktop; sleep 1; systemctl is-active desktop udisks2`);
    /** Ciò che il desktop ha aperto. */
    const opened = async (): Promise<string[]> => (await pc.run("findmnt -nro TARGET | grep -E '^(/run)?/media/' || true", quiet)).split('\n').filter(Boolean);
    const opens = (what: string): Promise<string[]> => until(`il desktop apre ${what}`, 30, async () => ((await opened()).length ? opened() : null));
    const answers = (): Promise<boolean> => call('GET', '/info').then(({ status }) => status === 200, () => false);
    const copied = (): Promise<boolean> => until('la copia è finita', 300, async () => (await ok('GET', '/admin/disks/pulse')).copy?.state === 'done');
    const mine = async (what: string): Promise<void> => {
      await sleep(2000);
      check(!(await opened()).length, what);
    };

    title('Una chiavetta con dei file');
    await twoMinutes();
    await pc.plug(stick);
    const [place] = await opens('la chiavetta');
    const seen = await seeing(stick);
    check(seen.contents.state === 'files' && seen.contents.names.includes('Città e caffè') && seen.can.eject.ok && seen.can.erase.ok, 'la pagina dice che cosa contiene');
    await ok('POST', '/admin/disks/import', { part: seen.parts[0].id, path: [], names: ['DCIM'], class_ids: [classId] });
    const { done } = await until('le foto sono copiate', 60, async () => {
      const { import: it } = await ok('GET', '/admin/disks/pulse');
      return it?.state === 'done' ? it : null;
    });
    check(done.files === 1, 'una foto');
    await ok('DELETE', '/admin/disks/import');

    title('Qualcuno la sta guardando dal desktop');
    await pc.run(`sudo systemd-run --quiet --unit=finestra --uid=prova --working-directory='${place}' sleep 600`);
    const held = await call('POST', `/admin/disks/${seen.id}/eject`);
    check(held.status === 409 && held.body.error.details.code === 'desktop', `non si scollega, e dice perché: ${JSON.stringify(held.body.error)}`);
    const refused = await call('POST', `/admin/disks/${seen.id}/use`, { as: 'backup', mark: seen.mark, erase: true, password: PASSWORD });
    check(refused.status === 409 && refused.body.error.details.code === 'desktop' && (await opened()).length === 1, `e non si cancella: ${JSON.stringify(refused.body.error)}`);
    await pc.run('sudo systemctl stop finestra');
    await ok('POST', `/admin/disks/${seen.id}/eject`);
    await mine('chiusa la finestra si scollega');
    await pc.yank(stick);

    title('Un disco nuovo, per i file');
    const t7 = T7();
    await pc.plug(t7);
    await use(find(await settled('si vede', (all) => find(all, 'T7')?.can.archive.ok), 'T7'), 'archive');
    check((await follow()).state === 'done', 'i file sono sul T7');
    await findAll();
    await mine('il desktop non lo apre');

    title('Un disco che il desktop ha già aperto, per le copie');
    const ready = EMPTY();
    await pc.plug(ready);
    await opens('il disco');
    await use(await seeing(ready), 'backup');
    check((await follow()).state === 'done', 'è pronto');
    await copied();
    await mine('adesso lo usa Mind, e il desktop lo lascia stare');

    title('Dopo un riavvio');
    await pc.restart();
    await until('il server risponde', 90, answers);
    await findAll();
    await settled('i dischi ci sono', (all) => find(all, 'T7')?.uses.includes('archive') && find(all, 'Dati')?.uses.includes('backup'));
    await pc.run('systemctl is-active desktop udisks2');
    await mine('il desktop non apre nessuno dei due');

    title('Si strappa il disco dei file, e si rimette');
    await pc.yank(t7);
    await until('il server si ferma', 30, async () => !(await answers()));
    await sleep(3000);
    await pc.plug(t7);
    await until('torna da solo', 90, answers);
    await findAll();
    await mine('il desktop non lo prende');

    title('La chiavetta di prima, aperta dal desktop, al posto del disco delle copie');
    await twoMinutes();
    await pc.plug(stick);
    await opens('la chiavetta');
    await use(await seeing(stick), 'backup', { erase: true });
    check((await follow()).state === 'done', 'cancellata, ed è pronta');
    await copied();
    check(!(await opened()).some((point) => point === place), 'la usa Mind');
    await opens('il disco che Mind non usa più');
    const last = await settled('la pagina lo sa', (all) => find(all, 'Ultra')?.uses.includes('backup') && !find(all, 'Dati')?.uses.length);
    last.disks.forEach((disk) => say(about(disk)));
    await ok('POST', `/admin/disks/${find(last, 'Dati').id}/eject`);
    await mine('e da lì si scollega');
    await pc.run('journalctl -b -u desktop --no-pager -o cat | tail -30; findmnt -l | grep -e mind -e media; cat /etc/udev/rules.d/90-nass-dischi.rules; systemctl --failed --no-pager');
  },

  /** Un disco per le copie, che va e viene. */
  async copia() {
    await begin();
    const stick = STICK();
    title('La copia di sicurezza, su una chiavetta che ha già dei file');
    const seen = await readable(stick);
    await use(seen, 'backup');
    check((await follow()).state === 'done', 'la chiavetta è pronta');
    const first = await until('la prima copia è finita', 300, async () => {
      const { copy } = await ok('GET', '/admin/disks/pulse');
      if (copy) say(JSON.stringify(copy));
      return copy?.state === 'done' ? copy : null;
    });
    await pc.run('findmnt -t exfat,fuseblk -o TARGET,SOURCE,OPTIONS; sudo sh -c "ls -la /mnt/mind-*/ /mnt/mind-*/copia-mind; nass controlla /mnt/mind-*/copia-mind --sha256"; systemctl list-timers --no-pager nass-copia.timer; systemctl status nass-copia --no-pager | head -20');
    check((await disks()).last_backup_at >= first.started_at, 'la data della copia è giusta');

    title('Si stacca, e quando torna la copia riparte da sola');
    await ok('POST', `/admin/disks/${seen.id}/eject`);
    await pc.yank(stick);
    const without = await settled('non c\'è più', ({ backup }) => backup && !backup.disk);
    say(JSON.stringify(without.backup));
    await upload('Dopo la copia.bin', randomBytes(5_000_000));
    await pc.plug(stick);
    await settled('è tornata', ({ backup }) => backup?.disk);
    await sleep(8000);
    check((await ok('GET', '/admin/disks/pulse')).copy.started_at === first.started_at, 'riattaccata subito non se ne fa un\'altra: basta quella dell\'ultima ora');
    await ok('POST', `/admin/disks/${find(await disks(), 'Ultra').id}/eject`);
    await pc.yank(stick);
    await settled('staccata di nuovo', ({ backup }) => backup && !backup.disk);
    await pc.run("sudo touch -d '2 hours ago' /var/lib/nass/backups/su-un-altro-disco.json");
    await pc.plug(stick);
    await until('dopo due ore la copia riparte da sola', 120, async () => {
      const { copy } = await ok('GET', '/admin/disks/pulse');
      return copy?.state === 'done' && copy.started_at > first.started_at ? copy : null;
    });

    /** Fa partire una copia, strappa la chiavetta nel momento giusto e guarda che lo si dica. Un computer veloce può averla già finita: allora si riprova con altro da copiare. */
    const torn = async (name: string, moment: (state: () => Promise<any>) => Promise<unknown>): Promise<void> => {
      for (let round = 1; ; round++) {
        const { copy: last } = await ok('GET', '/admin/disks/pulse');
        for (let i = 0; i < 2 + round * 2; i++) await upload(`${name}, ${round}.${i}.bin`, randomBytes(150_000_000));
        await ok('POST', '/admin/disks/backup/run', {});
        /** Quella nuova, da quando si vede. */
        const state = async (): Promise<any> => {
          const { copy } = await ok('GET', '/admin/disks/pulse');
          return copy?.started_at > last.started_at ? copy : null;
        };
        await moment(state);
        await pc.yank(stick);
        const now = await until('se ne accorge', 60, async () => {
          const copy = await state();
          if (copy) say(`${copy.state}, ${copy.bytes} di ${copy.of_bytes}`);
          return copy && copy.state !== 'running' ? copy : null;
        });
        say(JSON.stringify(now));
        await pc.run('sudo journalctl -b -u nass-copia -n 6 --no-pager -o cat | cut -c1-300');
        await pc.plug(stick);
        if (now.state === 'failed') {
          check(now.code === 'unplugged', 'dice che la chiavetta è stata staccata');
          return void await until('riattaccata, la copia si completa', 200, async () => (await ok('GET', '/admin/disks/pulse')).copy?.state === 'done');
        }
        check(round < 5, 'era già finita: si riprova con altro da copiare');
        await settled('è tornata', ({ backup }) => backup?.disk);
      }
    };
    title('Si strappa durante una copia');
    await torn('Altro', (state) => until('la copia va avanti', 60, async () => {
      const copy = await state();
      return copy && (copy.state !== 'running' || copy.bytes >= 100_000_000);
    }));

    title('Si strappa appena la copia comincia');
    for (const wait of [0, 400, 900]) await torn(`Dopo ${wait} ms`, () => sleep(wait));
    await pc.run('sudo sh -c "nass controlla /mnt/mind-*/copia-mind --sha256"');

    title('Un disco nuovo per le copie, al posto della chiavetta');
    const second = SECOND();
    await pc.plug(second);
    const other = find(await settled('si vede il disco nuovo', (all) => find(all, 'Passport')), 'Passport');
    say(about(other));
    await use(other, 'backup');
    check((await follow()).state === 'done', 'è pronto');
    await until('la copia è finita', 300, async () => (await ok('GET', '/admin/disks/pulse')).copy?.state === 'done');
    const now = await settled('la pagina lo sa', (all) => find(all, 'Passport')?.uses.includes('backup'));
    check(!find(now, 'Ultra').uses.length, 'la chiavetta è di nuovo libera');

    title('Dopo un riavvio');
    await pc.restart();
    await until('il server risponde', 60, () => call('GET', '/info').then(({ status }) => status === 200));
    const later = await settled('i dischi ci sono', (all) => find(all, 'Passport')?.uses.includes('backup'));
    check(later.backup?.disk, 'il disco delle copie è collegato');
    await ok('DELETE', '/admin/disks/backup', { password: PASSWORD });
    check(!(await settled('smesso', ({ backup }) => !backup)).backup, 'non è più il disco delle copie');
    await pc.run('findmnt -l | grep mind || true; systemctl --failed --no-pager; systemctl is-enabled nass-copia.timer || true');
  },

  /** Si toglie Mind, con i file su un disco scelto dalla pagina, e poi lo si rimette. */
  async togli() {
    await begin();
    const [t7, second] = [T7(), SECOND()];
    title('I file su un disco, le copie su un altro');
    for (const drive of [t7, second]) await pc.plug(drive);
    await use(find(await settled('si vedono', (all) => find(all, 'T7')?.can.archive.ok && find(all, 'Passport')), 'T7'), 'archive');
    check((await follow()).state === 'done', 'i file sono sul T7');
    await ok('DELETE', '/admin/disks/previous', { password: PASSWORD });
    check((await follow()).state === 'done', 'quelli di prima sono eliminati');
    await use(find(await settled('si può scegliere', (all) => find(all, 'Passport')?.can.backup.ok), 'Passport'), 'backup');
    check((await follow()).state === 'done', 'le copie vanno sul Passport');
    await until('la prima copia è finita', 300, async () => (await ok('GET', '/admin/disks/pulse')).copy?.state === 'done');

    title('Si toglie Mind, tenendo i file');
    const remains = 'ls /etc/systemd/system /etc/udev/rules.d; systemctl list-units --all --no-pager --plain --no-legend | grep -i -e nass -e mind || true; findmnt -l | grep mind || true; systemctl --failed --no-pager; ls -la /opt /usr/local/bin';
    await pc.run(`sudo bash nuova/install.sh --disinstalla --si; ${remains}`);
    check((await call('GET', '/info').catch(() => null)) === null, 'il server non c\'è più');
    const names = (await pc.run('ls /etc/systemd/system /etc/udev/rules.d; ls /opt', { quiet: true })).split('\n');
    check(!names.some((name) => name.includes('nass')), 'non resta nulla di suo tra i servizi, le regole e i programmi');
    check(Number(await pc.run('sudo find /mnt -path "*/objects/*" -type f | wc -l', { quiet: true })) >= kept.length, 'i file ci sono ancora');

    title('Si riavvia, e si reinstalla');
    await pc.restart();
    await pc.run(remains);
    await install('nuova');
    await findAll();
    const after = await settled('la pagina li ritrova', (all) => find(all, 'T7')?.uses.includes('archive'));
    after.disks.forEach((disk) => say(about(disk)));
    say(JSON.stringify(after.backup));
    check(find(after, 'Passport').uses.includes('backup'), 'anche il disco delle copie');

    title('Si toglie tutto, anche i file');
    const folder = (await pc.run("sudo sed -n 's/^NASS_DATA_DIR=//p' /etc/nass/nass.env", { quiet: true })).trim();
    await pc.run(`printf 's\\n%s\\n' '${folder}' | sudo bash nuova/install.sh --disinstalla; ${remains}; ls -la /mnt /var/lib/nass-dischi /etc/nass 2>&1 || true`);
    check((await pc.run(`sudo ls ${folder} 2>/dev/null || true`, { quiet: true })).trim() === '', 'i file non ci sono più');
  },

  /** La corrente manca in ogni momento di uno spostamento. */
  async interrotto() {
    await begin();
    const drives = [T7(REAL), SECOND(REAL)];
    for (const drive of drives) await pc.plug(drive);
    const isSwitching = ({ state }: any): boolean => state === 'switching';
    // Il passaggio comincia cinque secondi dopo che è stato annunciato, e dura circa un secondo.
    const moments: [what: string, when: (job: any) => boolean, after?: number][] = [
      ['appena cominciato a copiare', ({ step, done }) => step === 'copy' && done > 0],
      ['a metà della copia', ({ step, done, total }) => step === 'copy' && done > total * 0.5],
      ['mentre si controlla', ({ step }) => step === 'check'],
      ['quando il passaggio è annunciato', isSwitching],
      ['mentre il server si spegne', isSwitching, 5000],
      ['nel mezzo del passaggio', isSwitching, 5500],
      ['alla fine del passaggio', isSwitching, 6000],
    ];
    for (const [i, [what, when, after = 0]] of moments.entries()) {
      title(`Manca la corrente ${what}`);
      const target = drives[i % 2]!;
      const seen = find(await settled('i dischi ci sono', (all) => find(all, target.model)), target.model);
      say(about(seen));
      if (!seen.can.archive.ok && seen.can.archive.code === 'replug') {
        await ok('POST', `/admin/disks/${seen.id}/eject`);
        await pc.yank(target);
        await pc.plug(target);
      }
      const ready = find(await settled('si può usare', (all) => find(all, target.model)?.can.archive.ok), target.model);
      await use(ready, 'archive', { erase: ready.can.archive.erase, lose_mind_data: true });
      let isCut = false;
      const job = await follow(async (job) => {
        if (isCut || !when(job)) return;
        isCut = true;
        await sleep(after);
        say(`${job.step}, ${job.done} di ${job.total}: manca la corrente`);
        await pc.cut();
        await pc.boot(drives);
      });
      check(isCut && job.state === 'done', 'ha ripreso da solo, e ha finito');
      await findAll();
      await pc.run('findmnt -l | grep mind; systemctl --failed --no-pager');
      await ok('DELETE', '/admin/disks/job');
      await ok('DELETE', '/admin/disks/previous', { password: PASSWORD });
      check((await follow()).state === 'done', 'i file di prima sono eliminati');
      await findAll();
    }
  },

  /** Un danno che il controllo del disco non sa riparare da solo. Il disco si può ancora leggere: si entra, e dalla pagina i file si portano su un altro. */
  async rovinato() {
    await begin();
    const [t7, second] = [T7(), SECOND()];
    title('I file su un disco');
    await pc.plug(t7);
    await use(find(await settled('si vede', (all) => find(all, 'T7')), 'T7'), 'archive');
    check((await follow()).state === 'done', 'i file sono sul T7');
    await ok('DELETE', '/admin/disks/previous', { password: PASSWORD });
    check((await follow()).state === 'done', 'quelli di prima sono eliminati');

    title('Il disco si rovina');
    const point = (await pc.run('findmnt -nro TARGET | grep ^/mnt/mind-', { quiet: true })).trim();
    const device = (await pc.run(`findmnt -nro SOURCE ${point}`, { quiet: true })).trim();
    // Una cartella che nessun'altra contiene più, in un disco che sa di avere degli errori: senza chiedere, il controllo non la rimette a posto.
    await pc.run(`sudo mkdir ${point}/persa && sudo touch ${point}/persa/foglio
      sudo systemctl stop nass nass-dischi.socket nass-dischi && sudo umount ${point}
      sudo debugfs -w -R 'unlink /persa' ${device}; sudo debugfs -w -R 'set_super_value state 2' ${device}
      sudo e2fsck -fn ${device} || true
      sudo systemctl stop 'systemd-fsck@*'; sudo systemctl start nass-dischi.socket nass`);

    const locked = async (): Promise<void> => {
      const all = await until('Mind riparte lo stesso', 120, () => disks());
      await pc.run(`findmnt ${point}; systemctl show -p ActiveState,SubState,NRestarts nass; systemctl --failed --no-pager; sudo journalctl -b -u nass -u 'systemd-fsck@*' -n 25 --no-pager -o cat | cut -c1-300; systemctl is-system-running || true`);
      check(all.read_only, 'chi amministra sa che si può solo leggere');
      await findAll();
      const sent = await call('POST', '/uploads', { client_ref: randomUUID(), name: 'Non ci sta.bin', size: 3, modified_at: Date.now(), class_ids: [classId], folder_id: null });
      check(sent.status === 500 && sent.body.error.message === 'Il disco del server dà errori. Avvisa subito chi lo amministra.', 'chi carica un file sa che cosa non va');
      const mine = token;
      await enter();
      check((await disks()).read_only && token !== mine, 'si può ancora entrare con la password');
    };
    await locked();
    // Resta acceso, senza ricontrollare il disco ogni dieci secondi.
    const pid = await pc.run('systemctl show -p MainPID nass', { quiet: true });
    await sleep(30_000);
    check((await pc.run('systemctl show -p MainPID nass', { quiet: true })) === pid, 'non si ferma e non riparte');

    title('Il computer si riavvia');
    await pc.restart();
    // Chi era entrato mentre non si poteva scrivere deve rientrare: quella sessione stava solo in memoria.
    await until('il server risponde', 120, () => call('GET', '/info').then(({ status }) => status === 200));
    check((await call('GET', '/me/sessions')).status === 401, 'la sessione aperta a disco bloccato non c\'è più');
    await enter();
    await locked();

    title('I file si portano su un altro disco');
    await pc.plug(second);
    await use(find(await settled('si vede il disco nuovo', (all) => find(all, 'Passport')?.can.archive.ok), 'Passport'), 'archive');
    check((await follow()).state === 'done', 'sono sul Passport');
    await findAll();
    const after = await settled('la pagina è aggiornata', (all) => find(all, 'Passport')?.uses.includes('archive'));
    say(JSON.stringify(after.previous));
    check(!after.read_only && after.previous?.can.code === 'read_only', 'ci si scrive di nuovo, e quelli di prima si possono solo leggere');
    await upload('Di nuovo.bin', randomBytes(2_000_000));

    title('Il disco rovinato si prepara da capo');
    await ok('DELETE', '/admin/disks/previous', { password: PASSWORD, forget: true });
    await pc.yank(t7);
    await twoMinutes();
    await pc.plug(t7);
    const old = await settled('si vede di nuovo', (all) => find(all, 'T7')?.can.backup.ok && find(all, 'T7')?.can.erase.ok);
    say(about(find(old, 'T7')));
    if (!find(old, 'T7').can.backup.erase) {
      await use(find(old, 'T7'), 'backup', { lose_mind_data: true });
      const refused = await follow();
      check(refused.state === 'failed' && refused.reason.code === 'damaged', 'com\'è non si può usare, e dice perché');
      await ok('DELETE', '/admin/disks/job');
    }
    const blank = find(await settled('si può cancellare', (all) => find(all, 'T7')?.can.erase.ok), 'T7');
    await use(blank, 'backup', { erase: true, lose_mind_data: true });
    check((await follow()).state === 'done', 'adesso ci vanno le copie');
    await until('la prima copia è finita', 300, async () => (await ok('GET', '/admin/disks/pulse')).copy?.state === 'done');
    await findAll();
    await pc.run('findmnt -l | grep mind; systemctl --failed --no-pager');
  },

  /** Il disco si stacca sul più bello. */
  async strappi() {
    await begin();
    const [t7, second] = [T7(REAL), SECOND(REAL)];
    title('Si strappa il disco su cui si sta copiando');
    await pc.plug(t7);
    await use(find(await settled('si vede', (all) => find(all, 'T7')), 'T7'), 'archive');
    let isPulled = false;
    const failed = await follow(async ({ step, done, total }) => {
      if (isPulled || step !== 'copy' || done < total * 0.3) return;
      isPulled = true;
      await pc.yank(t7);
      say('strappato');
    });
    say(JSON.stringify(failed));
    check(failed.state === 'failed' && failed.reason.code === 'unplugged' && failed.can_retry, 'si è fermato, e dice perché');
    await findAll();
    await pc.run('findmnt -l | grep mind || true; systemctl is-active nass; lsblk');
    title('Si riattacca, e si riprova');
    await pc.plug(t7);
    await settled('si vede di nuovo', (all) => find(all, 'T7'));
    await ok('POST', '/admin/disks/job/retry', {});
    check((await follow()).state === 'done', 'finito');
    await findAll();

    title('Il disco nuovo dà un errore grave prima che si eliminino i file di prima');
    const left = async (): Promise<number> => Number(await pc.run('sudo find /var/lib/nass/objects -type f 2>/dev/null | wc -l', { quiet: true }));
    const before = await left();
    const point = (await pc.run('findmnt -nro TARGET | grep ^/mnt/mind-', { quiet: true })).trim();
    await recover(point);

    title('Un altro errore, subito dopo');
    await strike(point);
    // Appena ricollegato, di nuovo non ci si scrive: se si legge Mind resta acceso, altrimenti ci riprova.
    await sleep(25_000);
    const again = await until('il server risponde', 90, () => disks());
    say(`si può scrivere: ${!again.read_only}`);
    await pc.run('systemctl show -p ActiveState,SubState,NRestarts nass; sudo journalctl -b -u nass -n 12 --no-pager -o cat | cut -c1-300');
    await findAll();
    if (again.read_only) {
      await enter();
      check((await disks()).read_only, 'si può ancora entrare con la password');
      const asked = await call('DELETE', '/admin/disks/previous', { password: PASSWORD });
      say(`eliminare quelli di prima: ${asked.status} ${JSON.stringify(asked.body).slice(0, 600)}`);
      if (asked.status < 400) {
        const refused = await follow();
        check(refused.state === 'failed' && refused.reason.code === 'disk_errors' && refused.can_retry, 'si ferma, e dice che un disco dà errori');
      }
    }
    check(before > 0 && (await left()) === before, `i file di prima ci sono ancora tutti: ${before}`);

    title('Il computer si riavvia');
    await pc.restart();
    await until('il server risponde', 120, () => call('GET', '/info').then(({ status }) => status === 200));
    // Chi era entrato mentre non si poteva scrivere deve rientrare: quella sessione stava solo in memoria.
    await enter();
    const after = await disks();
    check(!after.read_only && after.error_at > Date.now() - 600_000, 'ci si scrive, e l\'avviso resta');
    await findAll();
    const { job } = await disks();
    say(JSON.stringify(job));
    if (job?.state === 'failed') await ok('POST', '/admin/disks/job/retry', {});
    else await ok('DELETE', '/admin/disks/previous', { password: PASSWORD });
    check((await follow()).state === 'done' && (await left()) === 0, 'quando il disco va di nuovo, quelli di prima si eliminano');
    await findAll();

    title('Si strappa il disco da cui si sta copiando');
    await pc.plug(second);
    await use(find(await settled('si vede il secondo', (all) => find(all, 'Passport')?.can.archive.ok), 'Passport'), 'archive');
    let isGone = false;
    const result = await Promise.race([follow(async ({ step, done, total }) => {
      if (isGone || step !== 'copy' || done < total * 0.3) return;
      isGone = true;
      await pc.yank(t7);
      say('strappato');
      await sleep(20_000);
      await pc.run('systemctl show -p ActiveState,SubState,ExecMainStatus nass nass-dischi-lavoro; sudo journalctl -b -u nass-dischi-lavoro -n 15 --no-pager -o cat');
      await pc.plug(t7);
    }), sleep(400_000).then(() => null)]);
    say(JSON.stringify(result));
    await until('il server risponde', 90, () => call('GET', '/info').then(({ status }) => status === 200));
    await findAll();
    if (result?.state === 'failed') {
      await ok('POST', '/admin/disks/job/retry', {});
      check((await follow()).state === 'done', 'riprovando finisce');
      await findAll();
    }
    await pc.run('findmnt -l | grep mind || true; systemctl --failed --no-pager');
  },
};

try {
  const tell = STORIES[story];
  if (!tell) throw new Error(`Le storie sono: ${Object.keys(STORIES).join(', ')}`);
  await tell();
  console.log(`\n${clock()}  Tutto a posto.`);
  await pc.cut();
  process.exit(0);
} catch (error) {
  console.error(`\n${clock()}  ${error instanceof Error ? error.stack : error}\n`);
  await pc.confess();
  process.exit(1);
}
