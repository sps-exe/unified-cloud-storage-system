import { useCallback, useEffect, useRef, useState } from 'react';
import { Harbour, type Job, type Ship } from './Harbour';
import { Logo } from './Logo';
import { MotionButton } from './MotionButton';
import { useMoving } from '../lib/motion';
import { formatBytes } from '../lib/api';
import { hullColor, kindOf } from '../lib/kinds';
import { Eye, Folder, Lock, Search, ShieldCheck } from './icons';

const GB = 1024 ** 3;
const START = [['personal', 4.5], ['college', 7.6], ['old phone', 1.2]] as const;
const SENDS = [
  { label: 'Video', name: 'holiday.mp4', size: 2.4 * GB },
  { label: 'Photos', name: 'album.png', size: 1.6 * GB },
  { label: 'Game', name: 'game.bin', size: 3.6 * GB },
];
/** Colourful containers already aboard, so the first look says "these ships carry files". */
const ABOARD = [['a.png', 'a.mp4', 'a.wav'], ['a.pdf', 'a.zip'], ['a.wav', 'a.png', 'a.mp4', 'a.pdf']];
const ship = (name: string, used: number, i: number): Ship => {
  const limit = 15 * GB, kept = 0.5 * GB;
  const cargo = ABOARD[i]!.map((f) => ({ color: kindOf(f).color, bytes: 1.2 * GB }));
  const managed = cargo.length * 1.2 * GB;
  return { id: name, name, color: hullColor(i), limit, other: used * GB, managed, held: 0, kept, usable: limit - used * GB - managed - kept, active: true, cargo };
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
  const [busy, setBusy] = useState(false);
  const state = useRef({ ships, id: 0, busy: false });
  state.current.ships = ships;

  const send = useCallback((n: number, tapped = false) => {
    const s = state.current;
    if (s.busy) return;
    const item = SENDS[n]!;
    const best = [...s.ships].sort((a, b) => b.usable - a.usable)[0]!;
    s.busy = true;
    setBusy(true);
    const id = ++s.id;
    if (best.usable < item.size) {
      setLine(`Now ${item.name} (${formatBytes(item.size)}) fits on no drive. The harbour starts over.`);
      setShips(START.map(([name, u], i) => ship(name, u, i)));
      s.busy = false;
      setBusy(false);
      return;
    }
    setLine(`${item.name} is ${formatBytes(item.size)}. ${best.name} has the most room, ${formatBytes(best.usable)}, so it goes there.`);
    const kind = kindOf(item.name);
    setJob({ id, name: item.name, label: item.label, color: kind.color, driveId: best.id, stage: 'done', tapped });
    setShips(s.ships.map((x) => (x.id === best.id ? { ...x, managed: x.managed + item.size, usable: x.usable - item.size, cargo: [...x.cargo!, { color: kind.color, bytes: item.size }] } : x)));
  }, []);
  // The harbour plays by itself until the visitor picks a file. A pick made while the crane works waits its turn.
  const moving = useMoving();
  const own = useRef<{ picked: boolean; next: number | null; turn: number }>({ picked: false, next: null, turn: 0 });
  useEffect(() => {
    const o = own.current;
    if (busy || (o.next === null && (o.picked || (!moving && o.turn > 0)))) return;
    const t = setTimeout(() => {
      const n = o.next ?? o.turn++ % SENDS.length;
      const tapped = o.next !== null;
      o.next = null;
      send(n, tapped);
    }, o.turn === 0 ? 900 : o.next === null ? 2600 : 100);
    return () => clearTimeout(t);
  }, [busy, ships, moving, send]);
  const pick = (n: number) => {
    own.current.picked = true;
    if (state.current.busy) own.current.next = n;
    else send(n, true);
  };
  return { ships, job, line, pick, settled: () => { state.current.busy = false; setBusy(false); } };
}

const Steps = () => {
  const box = (x: number, y: number, fill: string, dash = false) => <rect x={x} y={y} width="40" height="24" rx="2" fill={fill} stroke="#101b3a" strokeWidth="3" strokeDasharray={dash ? '6 5' : undefined} />;
  const steps = [
    { title: 'Compare', text: 'UCSS looks at the free space on every drive and picks the one with the most room.', look: 'bg-signal', art: <>{[[10, 52], [60, 26], [110, 66]].map(([x, h]) => <g key={x}><rect x={x} y="10" width="34" height="90" fill="#fff" stroke="#101b3a" strokeWidth="3" /><rect x={x} y={100 - h!} width="34" height={h} fill="#1647c4" stroke="#101b3a" strokeWidth="3" /></g>)}<path d="M66 4h22l-11 13z" fill="#f0451e" stroke="#101b3a" strokeWidth="3" className="hop" /></> },
    { title: 'Hold the space', text: 'It marks that space as taken before anything travels, so two uploads can never fight over the same spot.', look: 'bg-white', art: <>{box(46, 72, '#12a06b')}{box(90, 72, '#8fc1ff')}{box(46, 44, '#ff8fb0')}<rect className="hold" x="90" y="44" width="40" height="24" rx="2" fill="transparent" stroke="#101b3a" strokeWidth="3" strokeDasharray="6 5" /><path d="M10 100h154" stroke="#101b3a" strokeWidth="4" /></> },
    { title: 'Carry it whole', text: 'The file goes to Google Drive in one piece. If the line breaks, the held space is given back.', look: 'bg-crane text-ink', art: <><path d="M10 12h160" stroke="#101b3a" strokeWidth="8" /><g className="sway"><path d="M76 12v42M104 12v42" stroke="#101b3a" strokeWidth="3" />{box(70, 54, '#ffffff')}</g><path d="M10 100h154" stroke="#101b3a" strokeWidth="4" /></> },
    { title: 'Check it', text: 'It takes a fingerprint of every byte on the way. A file only counts as saved after the drive confirms it.', look: 'bg-[#4fd3a2]', art: <><rect x="10" y="34" width="108" height="62" rx="3" fill="#fff" stroke="#101b3a" strokeWidth="3" /><path className="tick" d="M38 65l18 17 34-36" fill="none" stroke="#0b7a4e" strokeWidth="10" /></> },
  ];
  return (
    <ol className="track grid sm:grid-cols-2 xl:grid-cols-4">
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
    <div className="min-h-dvh flex flex-col overflow-x-clip">
      <span className="hookline" aria-hidden />
      <div className="bg-signal">
        <header className="px-4 sm:px-8 h-16 sm:h-20 flex items-center justify-between gap-3">
          <span className="flex items-center gap-3"><Logo className="h-11 w-11" /><span className="display text-3xl">UCSS</span></span>
          <div className="flex items-center gap-2">
            <MotionButton className="btn btn-quiet" />
            {sampleMode && registrationOpen && <button className="btn btn-quiet hidden sm:inline-flex" onClick={() => onAuth(true)}>Create an account</button>}
            <button className="btn btn-ink" onClick={() => onAuth(false)}>Sign in</button>
          </div>
        </header>
        <main>
          <div className="px-4 sm:px-8 grid lg:grid-cols-[minmax(0,1fr)_minmax(320px,430px)] gap-x-10 gap-y-3 items-end">
            <h1 className="text-[clamp(46px,min(8.4vw,13vh),168px)] !leading-[0.88]">Many drives. One place.</h1>
            <div>
              <p className="text-base sm:text-xl leading-snug font-medium">{firstRun && !sampleMode ? 'This is a brand-new UCSS. ' : ''}UCSS joins the free space of all your Google Drives. You add a file, and it goes to the drive with the most room.</p>
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">{main}{sampleMode && <span className="text-[15px] font-medium">No sign-up, no Google account.</span>}</div>
            </div>
          </div>
          <div className="px-4 sm:px-8 pt-3 sm:pt-4 flex flex-wrap items-center gap-2" role="group" aria-label="Send a made-up file to the pictured drives">
            <span className="font-extrabold text-[17px] w-full sm:w-auto sm:mr-1">Watch one go. Send a:</span>
            {SENDS.map((s, n) => {
              const kind = kindOf(s.name);
              return <button key={s.name} className="btn border-2 border-ink grow sm:grow-0 !px-3 sm:!px-5" style={{ background: kind.color, color: kind.text }} onClick={() => demo.pick(n)}><kind.Icon className="h-5 w-5" />{s.label}</button>;
            })}
          </div>
          <div className="h-[390px] sm:h-[480px] mt-2"><Harbour ships={demo.ships} job={demo.job} onSettled={demo.settled} /></div>
        </main>
      </div>
      <p className="bg-sea text-white px-4 sm:px-8 py-4 text-[17px]" role="status">{demo.line || 'Three made-up drives. The red flag marks the one with the most room.'}</p>

      <div className="pin">
        <div className="stick">
          <h2 className="bg-ink text-white text-[clamp(40px,6vw,84px)] px-4 sm:px-8 pt-14 pb-10">What happens to one file</h2>
          <Steps />
          <span className="progress" aria-hidden />
        </div>
      </div>

      <section className="px-4 sm:px-8 py-16 grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-10">
        <h2 className="text-[clamp(40px,6vw,84px)] lg:sticky lg:top-10 self-start">After that, it feels like one big drive</h2>
        <ul>
          {FEATURES.map(({ Icon, title, text, color }) => (
            <li key={title} className="from-right flex gap-5 py-5 border-t-2 border-ink first:border-t-0 first:pt-0">
              <span className="wiggle h-16 w-20 shrink-0 grid place-items-center border-2 border-ink rounded-sm" style={{ backgroundColor: color, backgroundImage: 'repeating-linear-gradient(90deg,rgb(16 27 58/.16) 0 2px,transparent 2px 11px)' }}><Icon className="h-7 w-7" /></span>
              <div><h3 className="text-2xl sm:text-[28px]">{title}</h3><p className="mt-1.5 text-[17px] leading-snug max-w-[52ch]">{text}</p></div>
            </li>
          ))}
        </ul>
      </section>

      <section className="bg-sea-deep text-white px-4 sm:px-8 py-16 grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-10">
        <h2 className="from-left text-[clamp(40px,6vw,84px)]">What it will not do</h2>
        <div className="reveal text-[19px] leading-snug space-y-5 max-w-[56ch]">
          <p><strong className="text-signal">It never cuts a file into pieces.</strong> A file must fit on one drive. In return, every file is a normal file in your own Google Drive, even if UCSS is gone tomorrow.</p>
          <p><strong className="text-signal">It is not a backup.</strong> Each file is stored once. If you lose that Google account, you lose the files on it.</p>
          <p><strong className="text-signal">It cannot read your Drive.</strong> Google only lets it see the files it created itself.</p>
          <div className="pt-3">{main}</div>
        </div>
      </section>
      <footer className="bg-ink text-white px-4 sm:px-8 py-7 flex flex-wrap items-center justify-between gap-3 text-[15px]">
        <span>Unified Cloud Storage System by Shaurya Pratap Singh</span>
        <a className="inline-flex items-center min-h-[44px] underline underline-offset-4 decoration-2 hover:text-signal" href="https://github.com/sps-exe/unified-cloud-storage-system">Source code</a>
      </footer>
    </div>
  );
}
