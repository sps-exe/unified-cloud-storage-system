// Made-up files for sample mode, built in the browser. They are real, openable files.

export interface SampleFile { label: string; size: string; /** A stand-in name, for the colour of its button. */ name: string; note?: string; make: () => Promise<File> }
const MB = 1024 * 1024;

/** Readers ignore bytes after the end of a PNG, so padding gives the picture the size we need. */
async function postcard(name: string, bytes: number, sky: string, hull: string): Promise<File> {
  const c = Object.assign(document.createElement('canvas'), { width: 1200, height: 800 });
  const g = c.getContext('2d')!;
  const rect = (color: string, x: number, y: number, w: number, h: number) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  rect(sky, 0, 0, 1200, 800);
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(900, 260, 130, 0, 7); g.fill();
  rect('#1647c4', 0, 560, 1200, 240);
  ['#f0451e', '#12a06b', '#8fc1ff', '#ffffff', '#ff8fb0', '#f0451e', '#ffffff', '#12a06b'].forEach((color, i) => rect(color, 260 + (i % 4) * 120, 380 + Math.floor(i / 4) * 62, 112, 56));
  g.fillStyle = hull; g.beginPath(); g.moveTo(180, 505); g.lineTo(960, 505); g.lineTo(890, 620); g.lineTo(250, 620); g.fill();
  g.fillStyle = '#101b3a'; g.font = '800 64px "Archivo Variable", Arial'; g.fillText('Hello from the harbour', 60, 120);
  const png = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
  return new File([png, new Uint8Array(Math.max(0, bytes - png.size))], name, { type: 'image/png' });
}

/** A short tune as a WAV file, repeated until it is about the size we need. */
async function tune(name: string, bytes: number): Promise<File> {
  const rate = 22050;
  const samples = Math.floor((bytes - 44) / 2);
  const data = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at: number, s: string) => [...s].forEach((ch, i) => data.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); data.setUint32(4, 36 + samples * 2, true); text(8, 'WAVEfmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, rate, true); data.setUint32(28, rate * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true); text(36, 'data'); data.setUint32(40, samples * 2, true);
  const notes = [262, 330, 392, 523, 392, 330, 294, 349, 440, 587, 440, 349];
  for (let i = 0; i < samples; i++) {
    const t = i / rate, beat = t / 0.28, note = notes[Math.floor(beat) % notes.length]!;
    data.setInt16(44 + i * 2, Math.sin(2 * Math.PI * note * t) * Math.exp(-3 * (beat % 1)) * 9000, true);
  }
  return new File([data.buffer], name, { type: 'audio/wav' });
}

const copies = new Map<string, number>();
const named = (base: string, ext: string) => {
  const n = (copies.get(base) ?? 0) + 1;
  copies.set(base, n);
  return n > 1 ? `${base} ${n}.${ext}` : `${base}.${ext}`;
};

export const SAMPLE_FILES: SampleFile[] = [
  { label: 'Postcard', size: '3 MB', name: 'a.png', make: () => postcard(named('postcard', 'png'), 3 * MB, '#ffc21a', '#f0451e') },
  { label: 'Tune', size: '5 MB', name: 'a.wav', make: () => tune(named('harbour tune', 'wav'), 5 * MB) },
  { label: 'Poster', size: '8 MB', name: 'a.png', make: () => postcard(named('big poster', 'png'), 8 * MB, '#ff8fb0', '#12a06b') },
  { label: 'Laptop backup', size: '22 MB', name: 'a.zip', note: 'too big for any one drive', make: async () => new File([new Uint8Array(22 * MB)], 'laptop backup.zip', { type: 'application/zip' }) },
];
