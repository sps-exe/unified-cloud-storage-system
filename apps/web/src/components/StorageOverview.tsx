import React from 'react';
import { formatBytes } from '../lib/api';
import { useCount, type Ship } from './Harbour';

const Bytes = ({ value }: { value: number }) => <span className="display text-2xl tabular-nums">{formatBytes(useCount(value))}</span>;

/** The pool in numbers. The colour chips are the legend for the harbour. */
export const StorageOverview: React.FC<{ ships: Ship[] }> = ({ ships }) => {
  const active = ships.filter((s) => s.active); // only connected drives can take files, so only they count
  const sum = (pick: (s: Ship) => number) => active.reduce((n, s) => n + pick(s), 0);
  const total = sum((s) => s.limit);
  const free = sum((s) => Math.max(0, s.limit - s.other - s.managed - s.held));
  const away = ships.length - active.length;
  const cells = [
    { name: 'Whole pool', value: total, note: `${active.length} ${active.length === 1 ? 'drive' : 'drives'}${away > 0 ? `, ${away} more not connected` : ''}` },
    { name: 'Your files here', value: sum((s) => s.managed), note: 'saved through UCSS', chip: 'linear-gradient(90deg,#ff7a4d 33%,#ff8fb0 33% 66%,#4fd3a2 66%)' },
    { name: 'Other things', value: sum((s) => s.other), note: 'Gmail, Photos and so on', chip: '#b98a5e' },
    { name: 'On the way', value: sum((s) => s.held), note: 'space held for uploads', chip: 'repeating-linear-gradient(135deg,#f0451e 0 4px,#fff 4px 8px)' },
    { name: 'Free', value: free, note: `${total > 0 ? ((free / total) * 100).toFixed(1) : 0}% of the pool, counting what is kept empty`, chip: '#ffe08a' },
  ];
  return (
    <dl className="bg-sea text-white grid grid-cols-2 md:grid-cols-5 gap-x-4 gap-y-4 px-4 sm:px-6 py-5">
      {cells.map((c, i) => (
        <div key={c.name} className={`reveal ${i === 0 ? 'col-span-2 md:col-span-1' : ''}`}>
          <dt className="text-sm flex items-center gap-2">{c.chip && <span className="h-3.5 w-5 border border-ink shrink-0" style={{ background: c.chip }} />}{c.name}</dt>
          <dd className="mt-1"><Bytes value={c.value} /><span className="block text-[13px] text-white/85">{c.note}</span></dd>
        </div>
      ))}
    </dl>
  );
};
