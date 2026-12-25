import { open } from 'node:fs/promises';
import { splitExt } from '../core/names.ts';
import type { Kind } from '../files/model.ts';

// Che cos'è un file: lo dicono i primi byte e l'estensione. Ciò che dichiara il telefono conta solo quando non resta altro.

export interface FileType {
  kind: Kind;
  mime: string;
}

/** Una riga per tipo: `tipo mime: estensioni`. La prima riga in cui un'estensione compare è quella che vale. */
const KNOWN: Record<Kind, string> = {
  image: `
    image/jpeg: jpg jpeg jpe jfif
    image/png: png apng
    image/gif: gif
    image/webp: webp
    image/heic: heic heics
    image/heif: heif hif
    image/avif: avif
    image/jxl: jxl
    image/tiff: tif tiff
    image/bmp: bmp dib
    image/x-icon: ico
    image/svg+xml: svg
    image/vnd.adobe.photoshop: psd psb
    image/x-adobe-dng: dng
    image/x-canon-cr2: cr2
    image/x-canon-cr3: cr3
    image/x-canon-crw: crw
    image/x-nikon-nef: nef nrw
    image/x-sony-arw: arw srf sr2
    image/x-olympus-orf: orf
    image/x-panasonic-rw2: rw2 rwl
    image/x-fuji-raf: raf
    image/x-pentax-pef: pef
    image/x-samsung-srw: srw
    image/x-raw: raw 3fr erf kdc mrw x3f`,
  video: `
    video/mp4: mp4 m4v mp4v
    video/quicktime: mov qt
    video/x-matroska: mkv
    video/webm: webm
    video/x-msvideo: avi divx
    video/x-ms-wmv: wmv asf
    video/x-flv: flv f4v
    video/mpeg: mpg mpeg mpe m1v m2v vob
    video/mp2t: mts m2ts m2t
    video/3gpp: 3gp 3gpp
    video/3gpp2: 3g2
    video/ogg: ogv`,
  audio: `
    audio/mpeg: mp3 mp2 mpga
    audio/mp4: m4a m4b m4p m4r
    audio/aac: aac adts
    audio/flac: flac
    audio/ogg: ogg oga opus spx
    audio/wav: wav wave
    audio/x-w64: w64
    audio/aiff: aif aiff aifc
    audio/x-caf: caf
    audio/x-ms-wma: wma
    audio/amr: amr
    audio/ac3: ac3
    audio/eac3: eac3 ec3
    audio/midi: mid midi kar
    audio/x-matroska: mka
    audio/x-ape: ape
    audio/x-wavpack: wv
    audio/x-tta: tta
    audio/x-musepack: mpc
    audio/x-dsf: dsf
    audio/x-dff: dff
    audio/basic: au snd`,
  document: `
    application/pdf: pdf
    text/plain: txt text log ini conf cfg env toml properties py rb pl sh zsh bash bat ps1 c h cc cpp hpp cs java kt swift go rs php lua r m mm ts tsx jsx vue scss less diff patch srt
    text/markdown: md markdown
    text/csv: csv
    text/tab-separated-values: tsv tab
    text/html: html htm xhtml
    text/css: css
    text/javascript: js mjs cjs
    text/calendar: ics
    text/vcard: vcf
    text/vtt: vtt
    text/x-tex: tex bib
    application/json: json geojson ipynb webmanifest
    application/yaml: yaml yml
    application/xml: xml xsd xsl plist
    application/sql: sql
    application/rtf: rtf
    application/epub+zip: epub
    application/x-mobipocket-ebook: mobi azw azw3
    application/msword: doc dot
    application/vnd.openxmlformats-officedocument.wordprocessingml.document: docx
    application/vnd.openxmlformats-officedocument.wordprocessingml.template: dotx
    application/vnd.ms-word.document.macroenabled.12: docm
    application/vnd.ms-excel: xls xlt
    application/vnd.openxmlformats-officedocument.spreadsheetml.sheet: xlsx
    application/vnd.openxmlformats-officedocument.spreadsheetml.template: xltx
    application/vnd.ms-excel.sheet.macroenabled.12: xlsm
    application/vnd.ms-powerpoint: ppt pps pot
    application/vnd.openxmlformats-officedocument.presentationml.presentation: pptx
    application/vnd.openxmlformats-officedocument.presentationml.slideshow: ppsx
    application/vnd.openxmlformats-officedocument.presentationml.template: potx
    application/vnd.ms-powerpoint.presentation.macroenabled.12: pptm
    application/vnd.oasis.opendocument.text: odt
    application/vnd.oasis.opendocument.spreadsheet: ods
    application/vnd.oasis.opendocument.presentation: odp
    application/vnd.oasis.opendocument.graphics: odg
    application/vnd.apple.pages: pages
    application/vnd.apple.numbers: numbers
    application/vnd.apple.keynote: key
    application/vnd.visio: vsd
    application/postscript: ps eps ai
    application/oxps: xps oxps
    message/rfc822: eml
    application/vnd.ms-outlook: msg
    application/pkcs7-mime: p7m
    application/pkcs7-signature: p7s
    application/gpx+xml: gpx
    application/vnd.google-earth.kml+xml: kml
    application/vnd.google-earth.kmz: kmz`,
  archive: `
    application/zip: zip
    application/vnd.rar: rar
    application/x-7z-compressed: 7z
    application/x-tar: tar
    application/gzip: gz tgz
    application/x-bzip2: bz2 tbz
    application/x-xz: xz txz
    application/zstd: zst
    application/x-apple-diskimage: dmg
    application/x-iso9660-image: iso
    application/vnd.android.package-archive: apk
    application/java-archive: jar
    application/x-xip: xip
    application/x-lzh-compressed: lzh lha`,
  other: `
    application/octet-stream: bin dat
    application/vnd.sqlite3: sqlite sqlite3 db
    application/x-pem-file: pem crt cer
    application/pkcs12: p12 pfx
    application/x-bittorrent: torrent
    application/vnd.apple.mpegurl: m3u8
    audio/x-mpegurl: m3u
    application/vnd.microsoft.portable-executable: exe dll
    application/x-msi: msi
    application/vnd.debian.binary-package: deb
    font/ttf: ttf
    font/otf: otf
    font/woff: woff
    font/woff2: woff2
    model/stl: stl
    model/obj: obj
    model/3mf: 3mf
    model/step: step stp
    image/vnd.dwg: dwg
    image/vnd.dxf: dxf
    application/vnd.sketchup.skp: skp`,
};

const byExt = new Map<string, FileType>();
const byMime = new Map<string, Kind>();
for (const [kind, lines] of Object.entries(KNOWN) as [Kind, string][]) {
  for (const line of lines.trim().split('\n')) {
    const [mime, exts] = line.trim().split(': ') as [string, string];
    if (!byMime.has(mime)) byMime.set(mime, kind);
    for (const ext of exts.split(' ')) if (!byExt.has(ext)) byExt.set(ext, { kind, mime });
  }
}

const UNKNOWN: FileType = { kind: 'other', mime: 'application/octet-stream' };
const known = (mime: string): FileType => ({ mime, kind: byMime.get(mime) ?? (/^(image|video|audio)\//.exec(mime)?.[1] as Kind | undefined) ?? 'other' });

// ---------------------------------------------------------------- Primi byte

/** Quanto basta leggere: i tar si riconoscono al byte 257, l'inizio di un PDF può stare ovunque nel primo KB. */
const HEAD = 2048;

/** Si provano nell'ordine, sui primi byte letti come latin1. Le firme fatte di sole lettere chiedono anche ciò che segue: una nota può cominciare con "caffè". */
const SIGNATURES: [RegExp, string][] = [
  [/^\xff\xd8\xff/, 'image/jpeg'], [/^\x89PNG\r\n\x1a\n/, 'image/png'], [/^GIF8[79]a/, 'image/gif'], [/^RIFF....WEBP/s, 'image/webp'],
  [/^(\xff\x0a[^\n\r -~]|\0\0\0\x0cJXL \r\n\x87\n)/, 'image/jxl'], [/^8BPS\0/, 'image/vnd.adobe.photoshop'], [/^BM....\0\0\0\0/s, 'image/bmp'],
  [/^FUJIFILMCCD-RAW /, 'image/x-fuji-raf'], [/^IIR[OS]/, 'image/x-olympus-orf'], [/^IIU\0/, 'image/x-panasonic-rw2'], [/^(II\*\0|MM\0\*)/, 'image/tiff'],
  [/^....ftyp(hei[cxms]|hev[cxms])/s, 'image/heic'], [/^....ftyp(mif1|msf1)/s, 'image/heif'], [/^....ftypavi[fs]/s, 'image/avif'], [/^....ftypcrx/s, 'image/x-canon-cr3'],
  [/^....ftypM4[ABP] /s, 'audio/mp4'], [/^....ftyp3g2/s, 'video/3gpp2'], [/^....ftyp3g/s, 'video/3gpp'], [/^....(ftypqt|moov|mdat|wide|free|skip|pnot)/s, 'video/quicktime'],
  [/^....ftyp/s, 'video/mp4'], [/^\x1aE\xdf\xa3.{0,60}webm/s, 'video/webm'], [/^\x1aE\xdf\xa3/, 'video/x-matroska'], [/^RIFF....AVI /s, 'video/x-msvideo'],
  [/^\x30\x26\xb2\x75\x8e\x66\xcf\x11/, 'video/x-ms-wmv'], [/^FLV\x01/, 'video/x-flv'], [/^\0\0\x01[\xb3\xba]/, 'video/mpeg'],
  [/^(G.{187}){3}|^(....G.{187}){3}/s, 'video/mp2t'], // pacchetti di 188 byte, o di 192 con l'ora davanti (videocamere)
  [/^(RIFF|RF64)....WAVE/s, 'audio/wav'], [/^riff\x2e\x91\xcf\x11/, 'audio/x-w64'], [/^FORM....AIF[FC]/s, 'audio/aiff'], [/^fLaC[\0\x80]/, 'audio/flac'], [/^OggS\0/, 'audio/ogg'],
  [/^ID3[\x02-\x04]\0/, 'audio/mpeg'], [/^caff\0\x01/, 'audio/x-caf'], [/^#!AMR(-WB)?\n/, 'audio/amr'], [/^MThd\0\0\0\x06/, 'audio/midi'], [/^MAC .[\x0e-\x10]/s, 'audio/x-ape'],
  [/^wvpk.{4}[\0-\xff][\x04]/s, 'audio/x-wavpack'], [/^TTA1[\x01\x02]\0/, 'audio/x-tta'], [/^(MPCKSH|MP\+[\x07\x17])/, 'audio/x-musepack'], [/^DSD \x1c\0\0\0/, 'audio/x-dsf'],
  [/^.{0,1019}%PDF-/s, 'application/pdf'], [/^\{\\rtf/, 'application/rtf'], [/^PK(\x03\x04|\x05\x06)/, 'application/zip'], [/^\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1/, 'application/msword'],
  [/^Rar!\x1a\x07/, 'application/vnd.rar'], [/^7z\xbc\xaf\x27\x1c/, 'application/x-7z-compressed'], [/^\x1f\x8b\x08/, 'application/gzip'], [/^BZh[1-9](1AY&SY|\x17rE8P\x90)/, 'application/x-bzip2'],
  [/^\xfd7zXZ\0/, 'application/x-xz'], [/^\x28\xb5\x2f\xfd/, 'application/zstd'], [/^.{257}ustar/s, 'application/x-tar'], [/^SQLite format 3\0/, 'application/vnd.sqlite3'],
];
/** Due byte soltanto: in un file qualunque possono capitare per caso, quindi valgono solo per chi non ha un'estensione nota. */
const HINTS: [RegExp, string][] = [
  [/^\xff[\xf0\xf1\xf8\xf9]/, 'audio/aac'], [/^\xff[\xe2-\xe7\xf2-\xf7\xfa-\xff][^\xf0-\xff]/, 'audio/mpeg'],
];

/** Firme comuni a molti formati: tra questi sceglie l'estensione. */
const SHARED: Record<string, RegExp> = {
  'application/zip': /^application\/(?!pdf)|^model\//,
  'application/msword': /^application\//,
  'application/gzip': /^application\/|^image\/svg/,
  'application/x-tar': /^application\//,
  'image/tiff': /^image\/(tiff|x-)/,
  'image/heic': /^image\/hei[cf]/,
  'image/heif': /^image\/hei[cf]/,
  'video/mp4': /^(video|audio)\/(mp4|quicktime|3gpp2?)/,
  'video/quicktime': /^(video|audio)\/(mp4|quicktime|3gpp2?)/,
  'video/3gpp': /^(video|audio)\/(mp4|3gpp2?|amr)/,
  'video/webm': /^(video|audio)\/(webm|x-matroska)/,
  'video/x-matroska': /^(video|audio)\/(webm|x-matroska)/,
  'video/x-ms-wmv': /^(video|audio)\/x-ms-/,
  'audio/ogg': /^(video|audio)\/ogg/,
  'audio/mpeg': /^audio\//, // le etichette ID3 si trovano davanti a qualunque audio
};

/** Nessun byte che un testo UTF-8 non può contenere. */
function isText(head: Buffer): boolean {
  if (!head.length || head.some((byte) => byte < 9 || (byte > 13 && byte < 32 && byte !== 27))) return false;
  // Il pezzo letto può finire a metà di un carattere: con `stream` quello incompleto non conta come errore.
  return !new TextDecoder().decode(head, { stream: true }).includes('\ufffd');
}

/** Tipi che un browser eseguirebbe: su questi non ci si fida di ciò che dichiara chi carica. */
const ACTIVE = /html|xml|svg|script|flash|pdf/;

/** Ciò che dicono i soli byte, o `null`. */
const signatureOf = (head: Buffer): string | null => {
  const text = head.toString('latin1');
  return SIGNATURES.find(([signature]) => signature.test(text))?.[1] ?? null;
};

/** Che cos'è un file con questi primi byte e questa estensione. */
export function typeFrom(head: Buffer, ext: string, claimed: string | null): FileType {
  const named = byExt.get(ext);
  const seen = signatureOf(head);
  if (seen) {
    if (named && (named.mime === seen || SHARED[seen]?.test(named.mime))) return named;
    return named?.kind === 'audio' && seen === 'video/mp4' ? known('audio/mp4') : known(seen);
  }
  // "server.key" è una chiave, non una presentazione.
  if (named) return named.mime.startsWith('application/vnd.apple.') && isText(head) ? known('text/plain') : named;
  const text = head.toString('latin1', 0, 4);
  const hint = HINTS.find(([signature]) => signature.test(text))?.[1];
  if (hint) return known(hint);
  if (isText(head)) return known('text/plain');
  return claimed && !ACTIVE.test(claimed) ? known(claimed) : UNKNOWN;
}

async function headOf(path: string): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEAD), 0, HEAD, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** Legge i primi byte di un file e ne decide il tipo. */
export const typeOf = async (path: string, name: string, claimed: string | null): Promise<FileType> => typeFrom(await headOf(path), splitExt(name).ext.toLowerCase(), claimed);

/** Il tipo secondo i soli byte, senza guardare il nome: è ciò che crederanno i programmi esterni. */
export const sniff = async (path: string): Promise<string | null> => signatureOf(await headOf(path));

/** Il tipo dichiarato dal telefono, in forma `tipo/sottotipo`; ciò che non lo è diventa quello generico. */
export function cleanMime(value: string): string {
  const mime = value.split(';')[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(mime) ? mime : UNKNOWN.mime;
}

/** C'è qualcosa da ricavare: durata, titolo, misure, una miniatura. */
export const needsAnalysis = (kind: Kind, mime: string): boolean => kind === 'image' || kind === 'video' || kind === 'audio' || mime === 'application/pdf';
