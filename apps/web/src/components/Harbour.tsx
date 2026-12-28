// =============================================================================
// The harbour: files are containers, drives are ships, and one crane carries each
// file, whole, to the ship with the most room. It draws what the server decided.
// =============================================================================

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatBytes } from '../lib/api';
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
}

export interface Job {
  id: number;
  name: string;
  size: number;
  color: string;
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
}

const CELLS = 32;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, reducedMotion() ? 0 : ms));
const boxWidth = (size: number, limit: number) => Math.round(Math.min(96, Math.max(44, 44 + (size / limit) * 150)));

/** Spring-driven crane. x is the trolley, y the hook, swing the angle of the load. */
class Crane {
  x = 0; y = 0; private vx = 0; private vy = 0; private swing = 0; private vs = 0;
  private tx = 0; private ty = 0; private frame = 0; private last = 0;
  private waiting: Array<() => void> = [];
  constructor(private draw: (x: number, y: number, swing: number) => void) {}

  place(x: number, y: number) { this.x = this.tx = x; this.y = this.ty = y; this.vx = this.vy = this.swing = this.vs = 0; this.draw(x, y, 0); }
  aim(x: number, y = this.ty) {
    this.tx = x; this.ty = y;
    if (reducedMotion()) return this.settle();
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
      const ax = clamp((this.tx - this.x) * 34 - this.vx * 11, 2600);
      const ay = clamp((this.ty - this.y) * 60 - this.vy * 15.5, 3200);
      this.vx = clamp(this.vx + ax * h, 900); this.vy = clamp(this.vy + ay * h, 520);
      this.x += this.vx * h; this.y += this.vy * h;
      this.vs += (-this.swing * 38 - this.vs * 4.2 - ax * 0.0016) * h;
      this.swing += this.vs * h;
    }
    this.draw(this.x, this.y, this.swing);
    if (this.waiting.length && Math.abs(this.tx - this.x) < 1.5 && Math.abs(this.ty - this.y) < 1.5 && Math.abs(this.vx) < 30) {
      const done = this.waiting; this.waiting = []; done.forEach((f) => f());
    }
    const still = Math.abs(this.tx - this.x) + Math.abs(this.ty - this.y) < 0.2 && Math.abs(this.vx) + Math.abs(this.vy) < 1 && Math.abs(this.swing) + Math.abs(this.vs) < 0.002;
    this.frame = still ? 0 : requestAnimationFrame(this.tick);
  };
}
const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

export function Harbour({ ships: incoming, job, onSettled, onPickShip, selectedId }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const trolley = useRef<HTMLDivElement>(null);
  const hoist = useRef<HTMLDivElement>(null);
  const swing = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 1000, h: 360 });
  const [visible, setVisible] = useState(true);
  const [load, setLoad] = useState<{ job: Job; at: 'quay' | 'hook'; width: number } | null>(null);
  const [hit, setHit] = useState<{ id: string; n: number } | null>(null);

  // While a container is in the air its ship must not already look full; the numbers land with it.
  const [ships, setShips] = useState(incoming);
  const latest = useRef({ incoming, job, onSettled });
  latest.current = { incoming, job, onSettled };
  const busy = useRef(false);
  const started = useRef(0); // last job the crane picked up
  useEffect(() => {
    const stored = (list: Ship[]) => list.reduce((sum, s) => sum + s.managed, 0);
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
    const gapMin = small ? 6 : 12;
    const quay = small ? 62 : Math.min(230, Math.max(150, size.w * 0.15));
    const shipW = Math.min(Math.max(240, size.h * 0.66), Math.max(small ? 86 : 150, (size.w - quay - gapMin * (n + 1)) / n));
    const sceneW = Math.max(size.w, quay + n * (shipW + gapMin) + gapMin);
    const gap = (sceneW - quay - n * shipW) / (n + 1);
    const water = size.h - (small ? 92 : 100);
    const holdH = small ? 72 : Math.round(Math.min(150, Math.max(92, size.h * 0.27)));
    const holdBottom = water - 20;
    return {
      quay, shipW, sceneW, water, holdH, holdBottom, rail: 26,
      left: (i: number) => quay + gap + i * (shipW + gap),
      holdW: shipW * 0.68,
      quayTop: water - 14,
    };
  }, [ships.length, size, small]);
  const geometry = useRef(at);
  geometry.current = at;

  const crane = useRef<Crane>();
  if (!crane.current) {
    crane.current = new Crane((x, y, s) => {
      if (trolley.current) trolley.current.style.transform = `translate3d(${x}px,0,0)`;
      if (hoist.current) hoist.current.style.transform = `translate3d(0,${y}px,0)`;
      if (swing.current) swing.current.style.transform = `rotate(${s}rad)`;
    });
  }
  const UP = 34;
  const wellTop = at.rail + 32;

  useLayoutEffect(() => {
    if (!busy.current) crane.current!.place(at.quay / 2, UP);
  }, [at]);
  useEffect(() => () => crane.current!.stop(), []);

  // With nothing to carry, the trolley looks where you point.
  const follow = (e: React.PointerEvent) => {
    if (busy.current || e.pointerType !== 'mouse' || reducedMotion()) return;
    const x = e.clientX - root.current!.getBoundingClientRect().left + root.current!.scrollLeft;
    crane.current!.aim(Math.max(30, Math.min(at.sceneW - 30, x)), UP);
  };

  useEffect(() => {
    if (!job || busy.current) return;
    busy.current = true;
    started.current = job.id;
    let alive = true;
    const run = async (first: Job) => {
      const c = crane.current!;
      const now = () => (latest.current.job?.id === first.id ? latest.current.job : { ...first, stage: 'done' as const });
      const g = () => geometry.current;
      const onQuay = () => g().quayTop - wellTop - 34 - 8;
      const limit = latest.current.incoming[0]?.limit ?? 1;
      const width = boxWidth(first.size, limit);

      root.current?.scrollTo({ left: 0, behavior: 'smooth' });
      setLoad({ job: first, at: 'quay', width });
      await sleep(260);
      await c.to(g().quay / 2, UP);
      await c.to(g().quay / 2, onQuay());
      setLoad({ job: first, at: 'hook', width });
      await sleep(90);
      await c.to(g().quay / 2, UP);
      while (alive && !now().driveId && now().stage === 'moving') await sleep2(60);
      const target = latest.current.incoming.findIndex((s) => s.id === now().driveId);
      if (alive && target >= 0) {
        const x = () => g().left(target) + g().shipW * 0.06 + g().holdW / 2;
        if (g().sceneW > g().quay + size.w * 0.5) root.current?.scrollTo({ left: x() - (root.current?.clientWidth ?? 0) / 2, behavior: 'smooth' });
        await c.to(x(), UP);
        const deck = () => g().holdBottom - g().holdH - wellTop - 34 - 8;
        await c.to(x(), Math.max(UP, deck() - 14));
        while (alive && now().stage === 'moving') await sleep2(60);
        if (alive && now().stage === 'done') {
          await c.to(x(), deck() + 20);
          setLoad(null);
          setShips(latest.current.incoming);
          setHit({ id: latest.current.incoming[target]?.id ?? '', n: first.id });
          latest.current.onSettled?.(first.id);
          await c.to(x(), UP);
          return;
        }
        await c.to(x(), UP);
      }
      // Refused, or it fits nowhere: the container goes back to where it came from.
      await c.to(g().quay / 2, UP);
      await c.to(g().quay / 2, onQuay());
      setLoad({ job: first, at: 'quay', width });
      latest.current.onSettled?.(first.id);
      await c.to(g().quay / 2, UP);
      await sleep(700);
      setLoad(null);
    };
    void (async () => {
      let done = -1;
      // A batch can be faster than the crane; it always carries the newest file and skips the ones between.
      while (alive && latest.current.job && latest.current.job.id !== done) {
        done = started.current = latest.current.job.id;
        await run(latest.current.job);
      }
      busy.current = false;
      setShips(latest.current.incoming);
    })();
    return () => { if (!root.current) alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id]);

  const sun = Math.min(250, (at.water - at.rail) * 0.95);
  const best = ships.filter((s) => s.active).reduce<Ship | null>((top, s) => (!top || s.usable > top.usable ? s : top), null);

  return (
    <div ref={root} className="harbour h-full" onPointerMove={follow}>
      <div className={`scene ${visible ? '' : 'paused'}`} style={{ width: at.sceneW }}>
        <div className="sun" style={{ width: sun, height: sun, right: '12%', top: at.water - sun * 0.84 }} />
        <svg className="city" style={{ top: at.water - 96 }} height="100" viewBox="0 0 1200 100" preserveAspectRatio="xMidYMax slice" aria-hidden>
          <path fill="currentColor" d="M0 100V62h70V44h44v18h30V30h8v-14h60v6h-52v8h10v32h86V50l30-14 30 14v12h52V24h22v38h70V40h58v22h28V20h8V8h64v6h-56v6h10v42h84V48l26-12 26 12 26-12 26 12v14h60V34h40v28h38V18h18v44h96V46h50v16h44V28h8V16h54v6h-46v6h10v34h40v38zM1040 62h160v38h-160z" />
        </svg>
        <div className="water back" style={{ height: size.h - at.water + 10 }}><div className="wave" /></div>

        <div className="leg" style={{ left: at.quay * 0.12, top: at.rail, height: at.water - at.rail }} />
        <div className="leg" style={{ left: at.quay * 0.88 - 14, top: at.rail, height: at.water - at.rail }} />
        <div className="brace" style={{ left: at.quay * 0.12 + 14, width: at.quay * 0.76 - 28, top: at.rail + 34, height: 8 }} />
        <div className="rail" style={{ top: at.rail }} />

        <div className="quay" style={{ width: at.quay, height: size.h - at.quayTop }} />
        {load?.at === 'quay' && <Box job={load.job} width={load.width} className="drop" style={{ left: at.quay / 2 - load.width / 2, top: at.quayTop - 34, zIndex: 3 }} />}

        {ships.map((s, i) => (
          <ShipView key={s.id} ship={s} left={at.left(i)} at={at} height={size.h} small={small} selected={selectedId === s.id}
            next={best?.id === s.id && s.usable > 0} hit={hit?.id === s.id ? hit.n : 0} onPick={onPickShip} />
        ))}

        <div className="water front" style={{ height: size.h - at.water - 14 }}><div className="wave" /></div>
        {ships.map((s, i) => (
          <div key={s.id} className="plate" aria-hidden style={{ left: at.left(i) - 6, width: at.shipW + 12, bottom: small ? 14 : 18 }}>
            <strong style={small ? { fontSize: 15 } : undefined}>{s.active ? formatBytes(s.usable) : 'Unplugged'}</strong>
            <span style={selectedId === s.id ? { textDecoration: 'underline', textUnderlineOffset: 3 } : undefined}>{small || !s.active ? '' : 'free on '}{s.name.split('@')[0]}</span>
          </div>
        ))}

        <div ref={trolley} className="trolley">
          <div className="cab" style={{ top: at.rail + 14 }} />
          <div className="well" style={{ top: wellTop }}>
            <div ref={hoist} className="hoist">
              <div ref={swing} className="swing">
                <div className="cable" style={{ left: -20 }} />
                <div className="cable" style={{ left: 18 }} />
                <div className="spreader" />
                {load?.at === 'hook' && <Box job={load.job} width={load.width} style={{ left: -load.width / 2, top: 8 }} />}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Waiting for the server is real time, with or without reduced motion. */
const sleep2 = (ms: number) => new Promise((r) => setTimeout(r, ms));

function Box({ job, width, className = '', style }: { job: Job; width: number; className?: string; style: React.CSSProperties }) {
  return (
    <div className={`box ${className}`} style={{ width, backgroundColor: job.color, ...style }}>
      <span>{job.name}</span>
    </div>
  );
}

function ShipView({ ship: s, left, at, height, small, next, hit, selected, onPick }: {
  ship: Ship; left: number; height: number; small: boolean; next: boolean; hit: number; selected: boolean; onPick?: (id: string) => void;
  at: { shipW: number; holdW: number; holdH: number; holdBottom: number; water: number };
}) {
  const count = (bytes: number) => (bytes <= 0 ? 0 : Math.max(1, Math.round((bytes / s.limit) * CELLS)));
  const other = Math.min(CELLS, count(s.other));
  const managed = Math.min(CELLS - other, count(s.managed));
  const held = Math.min(CELLS - other - managed, count(s.held));
  const keptRows = (s.kept / s.limit) * at.holdH;
  const top = at.holdBottom - at.holdH;
  const hullH = 40;
  const label = `${s.name}: ${s.active ? `room for ${formatBytes(s.usable)}` : 'needs reconnecting'}`;
  const Tag = onPick ? 'button' : 'div';

  return (
    <Tag type={onPick ? 'button' : undefined} onClick={onPick && (() => onPick(s.id))} aria-label={onPick ? `${label}. Show only its files` : undefined} aria-pressed={onPick ? selected : undefined}
      className={`ship ${s.active ? '' : 'dark'}`} style={{ left, top, width: at.shipW, height: height - top }}>
      <div className="bob" style={{ animationDelay: `${-(left % 5)}s` }}>
        <div key={hit} className={`dip ${hit ? 'hit' : ''}`}>
          <div className={`flag ${next ? '' : 'down'}`} style={{ left: at.shipW * 0.87, top: small ? -34 : -44, height: 60, transform: undefined }}>
            <b style={{ left: 'auto', right: 0, clipPath: 'polygon(0 0, 100% 0, 100% 100%, 0 100%, 8px 50%)', padding: '6px 8px 6px 14px' }}>{small ? 'Next' : 'Most room'}</b>
          </div>
          <div className="bridge" style={{ left: at.shipW * 0.78, width: at.shipW * 0.17, top: at.holdH * 0.18, height: at.holdH * 0.82 + 2, background: s.active ? '#fff' : '#8c98b5' }}>
            <i style={{ top: 8 }} /><i style={{ top: 22 }} />
          </div>
          <div className="hold" style={{ left: at.shipW * 0.06, width: at.holdW, top: 0, height: at.holdH }}>
            {Array.from({ length: CELLS }, (_, cell) => {
              const fromBottom = (3 - Math.floor(cell / 8)) * 8 + (cell % 8);
              const kind = fromBottom < other ? 'other' : fromBottom < other + managed ? 'mine' : fromBottom < other + managed + held ? 'held' : '';
              return <div key={`${cell}${kind}`} className={`cell ${kind} ${kind && kind !== 'held' ? 'on' : ''} ${hit && kind === 'mine' ? 'pop' : ''}`} style={kind === 'mine' ? { background: s.active ? s.color : '#c3cde0' } : undefined} />;
            })}
          </div>
          <div className="loadline" title="Always kept free" style={{ left: at.shipW * 0.06 - 5, width: at.holdW + 10, top: keptRows }} />
          <svg className="hull" style={{ top: at.holdH - 2, height: hullH }} viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
            <path d="M0 0H100L93 40H10Z" fill={s.active ? s.color : '#8c98b5'} stroke="#101b3a" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <path d="M2.3 9H98.4" stroke="#101b3a" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
      </div>
    </Tag>
  );
}
