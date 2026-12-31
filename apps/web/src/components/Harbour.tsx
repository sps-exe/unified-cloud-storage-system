// =============================================================================
// The harbour: files are containers, drives are ships, and one crane carries each
// file, whole, to the ship with the most room. It draws what the server decided.
// =============================================================================

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatBytes } from '../lib/api';
import { Check, ChevronLeft, ChevronRight, Plus, X } from './icons';
import { still } from '../lib/motion';
import './harbour.css';

export interface Ship {
  id: string;
  name: string;
  color: string;
  limit: number;
  /** Bytes used by anything that is not a UCSS file (Gmail, Photos and so on). */
  other: number;
  managed: number;
  held: number;
  kept: number;
  usable: number;
  active: boolean;
  /** UCSS files on this drive, oldest first, so each keeps the colour of its kind. */
  cargo?: Array<{ color: string; bytes: number }>;
}

export interface Job {
  id: number;
  name: string;
  /** Kind of file in one or two words, written on the container. */
  label: string;
  color: string;
  text?: string;
  /** The person chose the drive, so the caption must not say UCSS compared them. */
  picked?: boolean;
  /** The visitor just asked for this one, so the page may scroll to show it. Never true for the self-playing demo. */
  tapped?: boolean;
  /** Known once the server has chosen. */
  driveId?: string;
  stage: 'moving' | 'done' | 'failed';
}

interface Props {
  ships: Ship[];
  job: Job | null;
  onSettled?: (jobId: number) => void;
  onPickShip?: (id: string) => void;
  selectedId?: string;
  /** Shown as a ghost ship when there is no drive yet. */
  onAdd?: () => void;
}

const ROWS = 3;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, still() ? 0 : ms));
/** Waiting for the server is real time, with or without reduced motion. */
const tickOver = () => new Promise((r) => setTimeout(r, 60));
const short = (name: string) => name.split('@')[0]!;
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

/** Spring-driven crane. x is the trolley, y the hook, swing the angle of the load. */
class Crane {
  x = 0; y = 0; private vx = 0; private vy = 0; private swing = 0; private vs = 0;
  private tx = 0; private ty = 0; private frame = 0; private last = 0;
  private waiting: Array<() => void> = [];
  constructor(private draw: (x: number, y: number, swing: number) => void) {}

  place(x: number, y: number) { this.x = this.tx = x; this.y = this.ty = y; this.vx = this.vy = this.swing = this.vs = 0; this.draw(x, y, 0); }
  aim(x: number, y = this.ty) {
    this.tx = x; this.ty = y;
    if (still()) return this.settle();
    if (!this.frame) { this.last = performance.now(); this.frame = requestAnimationFrame(this.tick); }
  }
  /** Resolves when the hook has arrived. */
  to(x: number, y = this.ty) { return new Promise<void>((done) => { this.waiting.push(done); this.aim(x, y); }); }
  stop() { cancelAnimationFrame(this.frame); this.frame = 0; }

  private settle() { this.place(this.tx, this.ty); const done = this.waiting; this.waiting = []; done.forEach((f) => f()); }
  private tick = (now: number) => {
    let dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    while (dt > 0) {
      const h = Math.min(dt, 1 / 120);
      dt -= h;
      const ax = clamp((this.tx - this.x) * 62 - this.vx * 15, 4200);
      const ay = clamp((this.ty - this.y) * 110 - this.vy * 21, 5000);
      this.vx = clamp(this.vx + ax * h, 1500); this.vy = clamp(this.vy + ay * h, 850);
      this.x += this.vx * h; this.y += this.vy * h;
      this.vs += (-this.swing * 40 - this.vs * 5 - ax * 0.001) * h;
      this.swing += this.vs * h;
    }
    this.draw(this.x, this.y, this.swing);
    if (this.waiting.length && Math.abs(this.tx - this.x) < 4 && Math.abs(this.ty - this.y) < 3 && Math.abs(this.vx) < 70) {
      const done = this.waiting; this.waiting = []; done.forEach((f) => f());
    }
    const still = Math.abs(this.tx - this.x) + Math.abs(this.ty - this.y) < 0.2 && Math.abs(this.vx) + Math.abs(this.vy) < 1 && Math.abs(this.swing) + Math.abs(this.vs) < 0.002;
    this.frame = still ? 0 : requestAnimationFrame(this.tick);
  };
}

export function Harbour({ ships: incoming, job, onSettled, onPickShip, selectedId, onAdd }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const trolley = useRef<HTMLDivElement>(null);
  const hoist = useRef<HTMLDivElement>(null);
  const swing = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1000, h: 420 });
  const [scrolled, setScrolled] = useState(0);
  const [visible, setVisible] = useState(true);
  const [load, setLoad] = useState<{ job: Job; at: 'quay' | 'hook' } | null>(null);
  const [hit, setHit] = useState<{ id: string; n: number } | null>(null);
  const [landed, setLanded] = useState(0); // the job whose container has been put down or handed back

  // While a container is in the air its ship must not already look full; the numbers land with it.
  const [ships, setShips] = useState(incoming);
  const latest = useRef({ incoming, job, onSettled });
  latest.current = { incoming, job, onSettled };
  const busy = useRef(false);
  const started = useRef(0); // last job the crane picked up
  useEffect(() => {
    const stored = (list: Ship[]) => list.reduce((sum, s) => sum + s.managed + (s.cargo?.length ?? 0), 0);
    setShips((shown) => ((busy.current || (latest.current.job?.id ?? 0) > started.current) && stored(incoming) > stored(shown) ? shown : incoming));
  }, [incoming]);

  useLayoutEffect(() => {
    const el = root.current!;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read(); // before the first paint, so ships never jump into place
    const measure = new ResizeObserver(read);
    measure.observe(el);
    const seen = new IntersectionObserver(([e]) => setVisible(e!.isIntersecting));
    seen.observe(el);
    return () => { measure.disconnect(); seen.disconnect(); };
  }, []);

  const small = size.w < 700;
  const at = useMemo(() => {
    const n = Math.max(1, ships.length);
    const gap0 = small ? 6 : 14;
    const quay = small ? 90 : Math.min(230, Math.max(150, size.w * 0.14));
    const shipW = Math.min(small ? 190 : 400, Math.max(small ? 68 : 180, (size.w - quay - gap0 * (n + 1)) / n));
    const sceneW = Math.max(size.w, quay + n * (shipW + gap0) + gap0);
    const gap = (sceneW - quay - n * shipW) / (n + 1);
    const water = size.h - (small ? 30 : 38);
    const hullH = small ? 72 : 100;
    const hullTop = water + (small ? 10 : 14) - hullH;
    const cols = shipW < 130 ? 3 : 4;
    const brick = small ? 25 : 36;
    return {
      quay, shipW, sceneW, water, hullH, hullTop, cols, brick,
      deckTop: hullTop - ROWS * brick,
      rail: small ? 14 : 20,
      up: small ? 12 : 16,
      quayTop: water - (small ? 20 : 26),
      boxW: Math.min(quay - 8, small ? 82 : 116),
      boxH: small ? 36 : 46,
      left: (i: number) => quay + gap + i * (shipW + gap),
    };
  }, [ships.length, size, small]);
  const geometry = useRef(at);
  geometry.current = at;
  const wellTop = at.rail + 30;
  /** Hook height at which the container's bottom rests on `y`. */
  const hookFor = (y: number) => y - (at.rail + 30) - 10 - at.boxH;
  const hook = useRef(hookFor);
  hook.current = hookFor;

  const crane = useRef<Crane>();
  if (!crane.current) {
    crane.current = new Crane((x, y, s) => {
      if (trolley.current) trolley.current.style.transform = `translate3d(${x}px,0,0)`;
      if (hoist.current) hoist.current.style.transform = `translate3d(0,${y}px,0)`;
      if (swing.current) swing.current.style.transform = `rotate(${s}rad)`;
    });
  }

  useLayoutEffect(() => {
    if (!busy.current) crane.current!.place(at.quay / 2, at.up);
  }, [at]);
  useEffect(() => () => crane.current!.stop(), []);

  const best = ships.filter((s) => s.active).reduce<Ship | null>((top, s) => (!top || s.usable > top.usable ? s : top), null);
  const bestAt = best && best.usable > 0 ? ships.indexOf(best) : -1;

  const scrollTo = (left: number) => root.current?.scrollTo({ left, behavior: still() ? 'auto' : 'smooth' });
  // With nothing to carry, the winning ship must be on screen: it is the answer the picture gives.
  useEffect(() => {
    const el = root.current;
    if (!el || bestAt < 0 || busy.current) return;
    const left = at.left(bestAt);
    if (left < el.scrollLeft || left + at.shipW > el.scrollLeft + el.clientWidth) scrollTo(left + at.shipW - el.clientWidth + 6);
  }, [bestAt, at]);

  useEffect(() => {
    if (!job || busy.current) return;
    busy.current = true;
    started.current = job.id;
    let alive = true;
    const run = async (first: Job) => {
      const c = crane.current!;
      const now = () => (latest.current.job?.id === first.id ? latest.current.job : { ...first, stage: 'done' as const });
      const g = () => geometry.current;
      const home = () => g().quay / 2;
      const onQuay = () => hook.current(g().quayTop);

      // On a phone the button that was tapped may have pushed the crane out of view.
      if (first.tapped) root.current?.parentElement?.parentElement?.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
      scrollTo(0);
      setLoad({ job: first, at: 'quay' });
      await sleep(160);
      await c.to(home(), onQuay());
      setLoad({ job: first, at: 'hook' });
      await sleep(60);
      await c.to(home(), g().up);
      while (alive && !now().driveId && now().stage === 'moving') await tickOver();
      const target = latest.current.incoming.findIndex((s) => s.id === now().driveId);
      if (alive && target >= 0) {
        const x = () => g().left(target) + g().shipW * 0.4;
        if (g().sceneW > (root.current?.clientWidth ?? 0)) scrollTo(x() - (root.current?.clientWidth ?? 0) / 2);
        await c.to(x(), g().up);
        const deck = () => hook.current(g().deckTop);
        await c.to(x(), Math.max(g().up, deck() - 6));
        while (alive && now().stage === 'moving') await tickOver();
        if (alive && now().stage === 'done') {
          await c.to(x(), Math.max(g().up, deck() + g().brick));
          setLoad(null);
          setShips(latest.current.incoming);
          setHit({ id: latest.current.incoming[target]?.id ?? '', n: first.id });
          setLanded(first.id);
          latest.current.onSettled?.(first.id);
          await c.to(x(), g().up);
          return;
        }
        await c.to(x(), g().up);
      }
      // Refused, or it fits nowhere: the container goes back to where it came from.
      scrollTo(0);
      await c.to(home(), g().up);
      await c.to(home(), onQuay());
      setLoad({ job: first, at: 'quay' });
      setLanded(first.id);
      latest.current.onSettled?.(first.id);
      await c.to(home(), g().up);
      await sleep(600);
      setLoad(null);
    };
    void (async () => {
      let done = -1;
      // A batch can be faster than the crane; it always carries the newest file and skips the ones between.
      while (alive && latest.current.job && latest.current.job.id !== done) {
        done = started.current = latest.current.job.id;
        await run(latest.current.job);
      }
      // Park over the quay, so the trolley never covers a ship or its flag.
      await crane.current!.to(geometry.current.quay / 2, geometry.current.up);
      busy.current = false;
      setShips(latest.current.incoming);
    })();
    return () => { if (!root.current) alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  // The arrival mark stays long enough to be seen, also with motion turned off.
  useEffect(() => {
    if (!hit) return;
    const wait = setTimeout(() => setHit(null), 2600);
    return () => clearTimeout(wait);
  }, [hit]);

  const target = ships.find((s) => s.id === job?.driveId);
  const caption = !job
    ? { tone: '', text: ships.length === 0 ? 'Every drive you add becomes a ship here.' : best && bestAt >= 0 ? `Next file goes to ${short(best.name)}. It has the most room.` : 'No ship can take a file right now.' }
    : landed >= job.id && job.stage === 'done' ? { tone: 'good', text: `${job.name} is on ${target ? short(target.name) : 'the drive'}.` }
      : landed >= job.id && job.stage === 'failed' ? { tone: 'bad', text: `${job.name} was not saved. See why below.` }
        : target ? { tone: 'busy', text: `${job.name} goes to ${short(target.name)}. ${job.picked ? 'You picked it.' : 'It has the most room.'}` }
          : { tone: 'busy', text: `Looking for room for ${job.name}` };

  const before = ships.filter((_, i) => at.left(i) + at.shipW / 2 < scrolled).length;
  const after = ships.filter((_, i) => at.left(i) + at.shipW / 2 > scrolled + size.w).length;
  const sun = small ? 120 : 210;

  return (
    <div className="harbour-wrap">
      <div className="relative grow min-h-0">
        <div ref={root} className="harbour h-full" onScroll={(e) => setScrolled(e.currentTarget.scrollLeft)}>
          <div className={`scene ${visible ? '' : 'paused'}`} style={{ width: at.sceneW }}>
            <div className="sun" style={{ width: sun, height: sun, right: '8%', top: at.water - sun * 0.9 }} />
            <i className="cloud" aria-hidden style={{ top: at.rail + 34 }} />
            <i className="cloud slow" aria-hidden style={{ top: at.rail + 90 }} />
            <div className="water back" style={{ height: size.h - at.water + 12 }}><div className="wave" /></div>

            <div className="leg" style={{ left: 6, top: at.rail, height: at.quayTop - at.rail }} />
            <div className="leg" style={{ left: at.quay - 16, top: at.rail, height: at.quayTop - at.rail }} />
            <div className="rail" style={{ top: at.rail }} />

            {ships.map((s, i) => (
              <ShipView key={s.id} ship={s} left={at.left(i)} at={at} height={size.h} selected={selectedId === s.id}
                hit={hit?.id === s.id} onPick={onPickShip} />
            ))}
            {ships.length === 0 && onAdd && (
              <button type="button" className="ghost" style={{ left: at.quay + (small ? 8 : 40), width: Math.min(460, size.w - at.quay - (small ? 16 : 80)), top: at.deckTop, height: at.water - at.deckTop + 14 }} onClick={onAdd}>
                <Plus className="h-8 w-8" />Add your first drive
              </button>
            )}

            <div className="water front" style={{ height: size.h - at.water - 4 }}><div className="wave" /></div>
            <div className="quay" style={{ width: at.quay, height: size.h - at.quayTop }} />
            {load?.at === 'quay' && <Box job={load.job} width={at.boxW} height={at.boxH} className="drop" style={{ left: at.quay / 2 - at.boxW / 2, top: at.quayTop - at.boxH, zIndex: 6 }} />}

            <div ref={trolley} className="trolley">
              <div className="cab" style={{ top: at.rail - 4 }} />
              <div className="well" style={{ top: wellTop }}>
                <div ref={hoist} className="hoist">
                  <div ref={swing} className="swing">
                    <div className="cable" style={{ left: -22 }} />
                    <div className="cable" style={{ left: 19 }} />
                    <div className="spreader" />
                    {load?.at === 'hook' && <Box job={load.job} width={at.boxW} height={at.boxH} style={{ left: -at.boxW / 2, top: 10 }} />}
                  </div>
                </div>
              </div>
            </div>

            {bestAt >= 0 && (
              // Its own layer above the crane, so nothing can ever cover it. It hops to the new winner.
              <div className="flag" aria-hidden style={{ top: at.deckTop - (small ? 28 : 36), transform: `translateX(${at.left(bestAt) + at.shipW - 3}px)` }}>
                <b>Most room</b><i style={{ height: small ? 36 : 46 }} />
              </div>
            )}
          </div>
        </div>
        {before > 0 && <button type="button" className="more left-1" onClick={() => scrollTo(scrolled - size.w * 0.7)}><ChevronLeft className="h-4 w-4" />{before} more</button>}
        {after > 0 && <button type="button" className="more right-1" onClick={() => scrollTo(scrolled + size.w * 0.7)}>{after} more<ChevronRight className="h-4 w-4" /></button>}
      </div>
      <p className={`caption ${caption.tone}`} role="status">
        {caption.tone === 'good' && <Check className="h-6 w-6 shrink-0" />}
        {caption.tone === 'bad' && <X className="h-6 w-6 shrink-0" />}
        <span key={caption.text}>{caption.text}</span>
      </p>
    </div>
  );
}

function Box({ job, width, height, className = '', style }: { job: Job; width: number; height: number; className?: string; style: React.CSSProperties }) {
  return (
    <div className={`box ${className}`} style={{ width, height, backgroundColor: job.color, ...style }}>
      <span style={{ color: job.text ?? '#101b3a', backgroundColor: job.color }}>{job.label}</span>
    </div>
  );
}

/** Counts to the new number, so the room taken is something you watch happen. */
export function useCount(value: number) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    if (still()) { from.current = value; setShown(value); return; }
    let frame = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 700);
      from.current = start + (value - start) * (1 - (1 - k) ** 3);
      setShown(from.current);
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return Math.round(shown);
}

/** The containers of one ship, bottom row first: other things, then UCSS files, then space held for uploads. */
function bricks(s: Ship, slots: number) {
  const count = (bytes: number) => (bytes <= 0 ? 0 : Math.max(1, Math.round((bytes / s.limit) * slots)));
  const listed = (s.cargo ?? []).reduce((sum, c) => sum + c.bytes, 0);
  const held = Math.min(slots, count(s.held));
  const all = [
    ...Array.from({ length: count(s.managed - listed) }, () => '#12a06b'), // files beyond the ones we have colours for
    ...(s.cargo ?? []).flatMap((c) => Array.from({ length: Math.max(1, count(c.bytes)) }, () => c.color)),
  ];
  const mine = slots - held > 0 ? all.slice(-(slots - held)) : []; // the newest always stays in sight
  const other = Math.min(count(s.other), slots - held - mine.length);
  return [
    ...Array.from({ length: other }, () => ({ kind: 'other', color: '' })),
    ...mine.map((color) => ({ kind: 'mine', color })),
    ...Array.from({ length: held }, () => ({ kind: 'held', color: '' })),
  ];
}

function ShipView({ ship: s, left, at, height, hit, selected, onPick }: {
  ship: Ship; left: number; height: number; hit: boolean; selected: boolean; onPick?: (id: string) => void;
  at: { shipW: number; cols: number; brick: number; deckTop: number; hullTop: number; hullH: number; water: number };
}) {
  const free = useCount(s.usable);
  const label = `${s.name}: ${s.active ? `room for ${formatBytes(s.usable)}` : 'needs reconnecting'}`;
  const Tag = onPick ? 'button' : 'div';
  const deck = bricks(s, at.cols * ROWS);
  const newest = deck.reduce((last, b, i) => (b.kind === 'mine' ? i : last), -1);
  const deckH = ROWS * at.brick;
  const fill = s.active ? s.color : '#8c98b5';
  const onDark = fill === '#101b3a';

  return (
    <Tag type={onPick ? 'button' : undefined} onClick={onPick && (() => onPick(s.id))} aria-label={onPick ? `${label}. Show only its files` : undefined} aria-pressed={onPick ? selected : undefined}
      className={`ship ${s.active ? '' : 'dark'} ${selected ? 'selected' : ''}`} style={{ left, top: at.deckTop, width: at.shipW, height: height - at.deckTop }}>
      <div className="bob" style={{ animationDelay: `${-(left % 5)}s` }}>
        <div className={`dip ${hit ? 'hit' : ''}`}>
          <div className="deck" style={{ left: '7%', width: '66%', height: deckH, gridTemplateColumns: `repeat(${at.cols}, 1fr)`, gridTemplateRows: `repeat(${ROWS}, 1fr)` }}>
            {deck.map((b, i) => (
              <div key={`${i}${b.kind}${b.color}`} className={`brick ${b.kind} ${hit && i === newest ? 'fresh' : ''}`}
                style={{ gridRow: ROWS - Math.floor(i / at.cols), gridColumn: (i % at.cols) + 1, backgroundColor: b.kind === 'mine' ? (s.active ? b.color : '#c3cde0') : undefined }} />
            ))}
          </div>
          <div className="loadline" title="Always kept free" style={{ left: 'calc(7% - 5px)', width: 'calc(66% + 10px)', top: (s.kept / s.limit) * deckH }} />
          <div className="funnel" style={{ left: '81%', width: '10%', height: deckH * 0.3, top: deckH * 0.08 }} />
          {s.active && <span className="smoke" aria-hidden style={{ left: '82%', top: deckH * 0.08 - 6 }}><i /><i /><i /></span>}
          <div className="bridge" style={{ left: '75%', width: '23%', top: deckH * 0.38, height: deckH * 0.62 }}><i /><i /></div>
          <svg className="hull" style={{ top: deckH, height: at.hullH }} viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden>
            <path d="M0 0H100L98 50Q97 60 90 60H20Q9 40 0 0Z" fill={fill} />
            <path d="M11.5 46H98.4L98 50Q97 60 90 60H20Q15 53 11.5 46Z" fill="#c42f0c" />
            <path d="M0 0H100L98 50Q97 60 90 60H20Q9 40 0 0Z" fill="none" stroke="#101b3a" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
          </svg>
          <div className="plate" style={{ top: deckH + 6, color: onDark ? '#fff' : '#101b3a' }}>
            <strong>{s.active ? formatBytes(free) : 'Unplugged'}</strong>
            <span>{s.active && at.shipW > 200 ? 'free on ' : ''}{short(s.name)}</span>
          </div>
          {!s.active && <span className="broken" aria-hidden><X className="h-7 w-7" /></span>}
          {hit && <span className="arrived" aria-hidden><Check className="h-8 w-8" /></span>}
          {hit && <span className="splash" style={{ top: at.water - at.deckTop }} aria-hidden><i /><i /><i /><i /></span>}
        </div>
      </div>
    </Tag>
  );
}
