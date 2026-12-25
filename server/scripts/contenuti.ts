import { deflateSync } from 'node:zlib';

// File di esempio generati al volo: nessun contenuto di terzi, nessuno scaricamento.

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let at = 0;
  for (let y = 0; y < height; y++) {
    raw[at++] = 0;
    for (let x = 0; x < width; x++) for (const v of pixel(x, y)) raw[at++] = Math.max(0, Math.min(255, Math.round(v)));
  }
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

type Rgb = [number, number, number];
const hex = (c: string): Rgb => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => v + (b[i]! - v) * t) as Rgb;

/** Un paesaggio: cielo sfumato, sole, tre file di colline. */
export function landscape(seed: number, colors: [sky: string, horizon: string, hills: string], width = 1200, height = 800): Buffer {
  const [sky, horizon, hills] = colors.map(hex) as [Rgb, Rgb, Rgb];
  const sunX = width * (0.25 + ((seed * 37) % 50) / 100);
  const sunY = height * (0.28 + ((seed * 13) % 20) / 100);
  const wave = (x: number, k: number): number => Math.sin(x / (170 + k * 60) + seed * (k + 1)) * 40 + Math.sin(x / (61 + k * 17) + seed * 2.3 * (k + 1)) * 14;
  return png(width, height, (x, y) => {
    for (let k = 2; k >= 0; k--) {
      if (y > height * (0.6 + k * 0.13) + wave(x, k)) return mix(hills, [8, 14, 20], k * 0.28);
    }
    const t = Math.min(1, y / (height * 0.68));
    const base = mix(sky, horizon, t * t);
    const d = Math.hypot(x - sunX, y - sunY);
    return d < 46 ? [255, 246, 226] : mix(base, [255, 240, 210], Math.max(0, 0.45 - d / 900));
  });
}

/** Un PDF di una pagina, con titolo e righe di testo. */
export function pdf(title: string, lines: string[]): Buffer {
  const text = (s: string): string => s.replace(/[\\()]/g, '\\$&');
  const body = ['BT /F2 22 Tf 60 770 Td', `(${text(title)}) Tj ET`, 'BT /F1 11 Tf 60 735 Td 17 TL', ...lines.map((l) => `(${text(l)}) Tj T*`), 'ET', '0.04 0.42 0.45 RG 2 w 60 758 m 535 758 l S'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const start = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Accordi lenti in stereo, con titolo, artista e album nei dati del file WAV. */
export function song(tags: { title: string; artist: string; album: string; track: number }, chords: number[][], seconds: number): Buffer {
  const rate = 22050;
  const frames = rate * seconds;
  const data = Buffer.alloc(frames * 4);
  const beat = seconds / chords.length;
  for (let n = 0; n < frames; n++) {
    const t = n / rate;
    const chord = chords[Math.min(chords.length - 1, Math.floor(t / beat))]!;
    const local = t % beat;
    const envelope = Math.min(1, local / 0.6) * Math.min(1, (beat - local) / 0.8) * Math.min(1, t / 1.5) * Math.min(1, (seconds - t) / 2);
    let left = 0;
    let right = 0;
    chord.forEach((note, i) => {
      const f = 440 * 2 ** ((note - 69) / 12);
      const pan = 0.35 + (0.3 * i) / Math.max(1, chord.length - 1);
      const wave = Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * f * 2.003 * t) + 0.15 * Math.sin(2 * Math.PI * f * 0.5 * t);
      left += wave * (1 - pan);
      right += wave * pan;
    });
    const gain = (envelope * 9000) / chord.length;
    data.writeInt16LE(Math.round(left * gain), n * 4);
    data.writeInt16LE(Math.round(right * gain), n * 4 + 2);
  }
  const chunk = (id: string, content: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.write(id, 0, 'latin1');
    head.writeUInt32LE(content.length, 4);
    return Buffer.concat([head, content, ...(content.length % 2 ? [Buffer.alloc(1)] : [])]);
  };
  const zero = (s: string): Buffer => Buffer.from(`${s}\0`, 'utf8');
  const info = Buffer.concat([Buffer.from('INFO'), chunk('INAM', zero(tags.title)), chunk('IART', zero(tags.artist)), chunk('IPRD', zero(tags.album)), chunk('IPRT', zero(String(tags.track)))]);
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0);
  format.writeUInt16LE(2, 2);
  format.writeUInt32LE(rate, 4);
  format.writeUInt32LE(rate * 4, 8);
  format.writeUInt16LE(4, 12);
  format.writeUInt16LE(16, 14);
  const wave = Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', format), chunk('LIST', info), chunk('data', data)]);
  return chunk('RIFF', wave);
}
