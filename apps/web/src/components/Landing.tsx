import { useCallback, useEffect, useRef, useState } from 'react';
import { Harbour, type Job, type Ship } from './Harbour';
import { Logo } from './Logo';
import { formatBytes } from '../lib/api';
import { hullColor } from '../lib/kinds';
import { Eye, Folder, Lock, Search, ShieldCheck } from './icons';

const GB = 1024 ** 3;
const START = [['personal', 9.5], ['college', 11.2], ['old phone', 6.8]] as const;
const SENDS = [
  { label: 'a holiday video', name: 'holiday.mp4', size: 2.4 * GB, color: '#ff7a4d' },
  { label: 'a photo album', name: 'album.zip', size: 1.6 * GB, color: '#ffffff' },
  { label: 'a big game', name: 'game.iso', size: 3.6 * GB, color: '#4fd3a2' },
];
const ship = (name: string, used: number, i: number): Ship => {
  const limit = 15 * GB, kept = 0.5 * GB;
  return { id: name, name, color: hullColor(i), limit, other: used * GB, managed: 0, held: 0, kept, usable: limit - used * GB - kept, active: true };
};

interface LandingProps {
  sampleMode: boolean;
  registrationOpen: boolean;
  firstRun: boolean;
  starting: boolean;
  onSample: () => void;
  onAuth: (register: boolean) => void;
}

/** A drawing of the rule. It uses made-up drives; the sample behind the button runs the real engine. */
function useDemo() {
  const [ships, setShips] = useState<Ship[]>(() => START.map(([n, u], i) => ship(n, u, i)));
  const [job, setJob] = useState<Job | null>(null);
  const [line, setLine] = useState('');
  const state = useRef({ ships, id: 0, busy: false });
  state.current.ships = ships;

  const send = useCallback((n: number) => {
    const s = state.current;
    if (s.busy) return;
    const item = SENDS[n]!;
    const best = [...s.ships].sort((a, b) => b.usable - a.usable)[0]!;
    s.busy = true;
    const id = ++s.id;
    if (best.usable < item.size) {
      setLine(`Now ${item.name} (${formatBytes(item.size)}) fits on no drive. The harbour starts over.`);
      setShips(START.map(([name, u], i) => ship(name, u, i)));
      s.busy = false;
      return;
    }
    setLine(`${item.name} is ${formatBytes(item.size)}. ${best.name} has the most room, ${formatBytes(best.usable)}, so it goes there.`);
    setJob({ id, name: item.name, size: item.size, color: item.color, driveId: best.id, stage: 'done' });
    setShips(s.ships.map((x) => (x.id === best.id ? { ...x, managed: x.managed + item.size, usable: x.usable - item.size } : x)));
  }, []);
  useEffect(() => { const t = setTimeout(() => send(0), 900); return () => clearTimeout(t); }, [send]);
  return { ships, job, line, send, settled: () => { state.current.busy = false; } };
}

const Steps = () => {
  const box = (x: number, y: number, fill: string, dash = false) => <rect x={x} y={y} width="40" height="24" rx="2" fill={fill} stroke="#101b3a" strokeWidth="3" strokeDasharray={dash ? '6 5' : undefined} />;
  const steps = [
    { title: 'Compare', text: 'UCSS looks at the free space on every drive and picks the one with the most room.', look: 'bg-signal', art: <>{[[10, 52], [60, 26], [110, 66]].map(([x, h]) => <g key={x}><rect x={x} y="10" width="34" height="90" fill="#fff" stroke="#101b3a" strokeWidth="3" /><rect x={x} y={100 - h!} width="34" height={h} fill="#1647c4" stroke="#101b3a" strokeWidth="3" /></g>)}<path d="M66 4h22l-11 13z" fill="#f0451e" stroke="#101b3a" strokeWidth="3" transform="translate(0 -1)" /></> },
    { title: 'Hold the space', text: 'It marks that space as taken before anything travels, so two uploads can never fight over the same spot.', look: 'bg-white', art: <>{box(46, 72, '#12a06b')}{box(90, 72, '#8fc1ff')}{box(46, 44, '#ff8fb0')}{box(90, 44, 'none', true)}<path d="M10 100h154" stroke="#101b3a" strokeWidth="4" /></> },
    { title: 'Carry it whole', text: 'The file goes to Google Drive in one piece. If the line breaks, the held space is given back.', look: 'bg-crane text-ink', art: <><path d="M10 12h160" stroke="#101b3a" strokeWidth="8" /><path d="M76 12v42M104 12v42" stroke="#101b3a" strokeWidth="3" />{box(70, 54, '#ffffff')}<path d="M10 100h154" stroke="#101b3a" strokeWidth="4" /></> },
    { title: 'Check it', text: 'It takes a fingerprint of every byte on the way. A file only counts as saved after the drive confirms it.', look: 'bg-[#4fd3a2]', art: <><rect x="10" y="34" width="108" height="62" rx="3" fill="#fff" stroke="#101b3a" strokeWidth="3" /><path d="M38 65l18 17 34-36" fill="none" stroke="#0b7a4e" strokeWidth="10" /></> },
  ];
  return (
    <ol className="grid sm:grid-cols-2 xl:grid-cols-4">
      {steps.map((s, i) => (
        <li key={s.title} className={`${s.look} px-6 sm:px-8 pt-8 pb-10`}>
          <svg viewBox="8 0 180 106" className="h-32 w-auto" aria-hidden>{s.art}</svg>
          <h3 className="text-3xl mt-6">{i + 1}. {s.title}</h3>
          <p className="mt-2.5 text-[17px] leading-snug max-w-[34ch]">{s.text}</p>
        </li>
      ))}
    </ol>
  );
};

const FEATURES = [
  { Icon: Search, title: 'Search every drive at once', text: 'One list, one search box. You never need to know which account has the file.', color: '#8fc1ff' },
  { Icon: Eye, title: 'Look without downloading', text: 'Watch a video, play a song, read a PDF. Jump to the middle of a film and only that part is fetched.', color: '#ff8fb0' },
  { Icon: Folder, title: 'Open it as a folder', text: 'Add the whole pool to Finder or File Explorer and copy files like on any disk.', color: '#ffc21a' },
  { Icon: Lock, title: 'Lock private files', text: 'Your browser scrambles the file before it leaves. Google and the server never see what is inside.', color: '#f0451e' },
  { Icon: ShieldCheck, title: 'It repairs itself', text: 'When an upload breaks, the space it held is found and given back, without you doing anything.', color: '#4fd3a2' },
];

export function Landing({ sampleMode, registrationOpen, firstRun, starting, onSample, onAuth }: LandingProps) {
  const demo = useDemo();
  const main = sampleMode ? (
    <button className="btn btn-main !min-h-[54px] !px-7 !text-lg" onClick={onSample} disabled={starting}>{starting ? 'Getting the drives ready' : 'Try it with pretend drives'}</button>
  ) : (
    <button className="btn btn-main !min-h-[54px] !px-7 !text-lg" onClick={() => onAuth(registrationOpen)}>{registrationOpen ? 'Create an account' : 'Sign in'}</button>
  );

  return (
    <div className="min-h-dvh flex flex-col">
      <div className="bg-signal flex flex-col min-h-[min(100dvh,980px)]">
        <header className="px-4 sm:px-8 h-20 flex items-center justify-between gap-3 shrink-0">
          <span className="flex items-center gap-3"><Logo className="h-12 w-12 -ml-1" /><span className="display text-3xl">UCSS</span></span>
          <div className="flex items-center gap-2">
            {sampleMode && registrationOpen && <button className="btn btn-quiet hidden sm:inline-flex" onClick={() => onAuth(true)}>Create an account</button>}
            <button className="btn btn-ink" onClick={() => onAuth(false)}>Sign in</button>
          </div>
        </header>
        <main className="px-4 sm:px-8 pt-2 sm:pt-4 pb-6 grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,430px)] gap-x-10 gap-y-5 items-end">
          <h1 className="text-[clamp(56px,10.5vw,190px)] !leading-[0.86]">Many drives. One place.</h1>
          <div>
            <p className="text-lg sm:text-xl leading-snug font-medium">{firstRun && !sampleMode ? 'This is a brand-new UCSS. ' : ''}UCSS joins the free space of all your Google Drive accounts. You add a file, and it finds the drive with the most room.</p>
            <div className="mt-5">{main}</div>
            {sampleMode && <p className="mt-3 text-[15px]">No sign-up and no Google account.</p>}
          </div>
        </main>
        <div className="grow min-h-[330px] h-[330px]"><Harbour ships={demo.ships} job={demo.job} onSettled={demo.settled} /></div>
      </div>
      <div className="bg-sea text-white px-4 sm:px-8 pt-2 pb-8">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-bold text-lg mr-1">Send</span>
          {SENDS.map((s, n) => <button key={s.name} className="btn bg-white text-ink hover:bg-signal" onClick={() => demo.send(n)}>{s.label}</button>)}
        </div>
        <p className="mt-3 text-[17px] min-h-[3em] sm:min-h-[1.6em] max-w-[80ch]" role="status">{demo.line || 'Three made-up drives. The red flag marks the one with the most room.'}</p>
      </div>

      <h2 className="bg-ink text-white text-[clamp(40px,6vw,84px)] px-4 sm:px-8 pt-14 pb-10">What happens to one file</h2>
      <Steps />

      <section className="px-4 sm:px-8 py-16 grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-10">
        <h2 className="text-[clamp(40px,6vw,84px)] lg:sticky lg:top-10 self-start">After that, it feels like one big drive</h2>
        <ul>
          {FEATURES.map(({ Icon, title, text, color }) => (
            <li key={title} className="flex gap-5 py-5 border-t-2 border-ink first:border-t-0 first:pt-0">
              <span className="h-16 w-20 shrink-0 grid place-items-center border-2 border-ink rounded-sm" style={{ backgroundColor: color, backgroundImage: 'repeating-linear-gradient(90deg,rgb(16 27 58/.16) 0 2px,transparent 2px 11px)' }}><Icon className="h-7 w-7" /></span>
              <div><h3 className="text-2xl sm:text-[28px]">{title}</h3><p className="mt-1.5 text-[17px] leading-snug max-w-[52ch]">{text}</p></div>
            </li>
          ))}
        </ul>
      </section>

      <section className="bg-sea-deep text-white px-4 sm:px-8 py-16 grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-10">
        <h2 className="text-[clamp(40px,6vw,84px)]">What it will not do</h2>
        <div className="text-[19px] leading-snug space-y-5 max-w-[56ch]">
          <p><strong className="text-signal">It never cuts a file into pieces.</strong> A file must fit on one drive. In return, every file is a normal file in your own Google Drive, even if UCSS is gone tomorrow.</p>
          <p><strong className="text-signal">It is not a backup.</strong> Each file is stored once. If you lose that Google account, you lose the files on it.</p>
          <p><strong className="text-signal">It cannot read your Drive.</strong> Google only lets it see the files it created itself.</p>
          <div className="pt-3">{main}</div>
        </div>
      </section>
      <footer className="bg-ink text-white px-4 sm:px-8 py-7 flex flex-wrap items-center justify-between gap-3 text-[15px]">
        <span>Unified Cloud Storage System by Shaurya Pratap Singh</span>
        <a className="underline underline-offset-4 decoration-2 hover:text-signal" href="https://github.com/sps-exe/unified-cloud-storage-system">Source code</a>
      </footer>
    </div>
  );
}
