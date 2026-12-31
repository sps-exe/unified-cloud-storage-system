import React, { useEffect, useState } from 'react';
import { api, formatBytes } from '../lib/api';
import { Problem } from './Sheet';

interface DriveFile { id: string; accountId: string; email: string; name: string; bytes: number; modified: string | null; link: string | null }
interface Listing { drives: Array<{ email: string; count: number; problem: string | null }>; files: DriveFile[] }

export const DriveFiles: React.FC<{ drives: number; onChanged: () => void }> = ({ drives, onChanged }) => {
  const [shown, setShown] = useState(25);
  const [search, setSearch] = useState('');
  const [data, setData] = useState<Listing | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      try {
        const res = await api.request<Listing>(`/api/accounts/files?q=${encodeURIComponent(search)}`);
        if (!stale) { setData(res.data); setPicked(new Set()); }
      } catch (e) {
        if (!stale) setError(e instanceof Error ? e.message : 'Your drives could not be read');
      }
    }, search ? 400 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [search, reload, drives]); // a newly connected drive is read straight away

  const key = (f: DriveFile) => `${f.accountId}:${f.id}`;
  const chosen = data?.files.filter((f) => picked.has(key(f))) ?? [];
  const chosenBytes = chosen.reduce((sum, f) => sum + f.bytes, 0);

  const bin = async () => {
    if (!window.confirm(`Move ${chosen.length} file${chosen.length === 1 ? '' : 's'} to Google Drive's Trash? You can restore them there for 30 days.`)) return;
    setBusy(true); setError(''); setDone('');
    let moved = 0;
    for (const f of chosen) {
      try {
        await api.request(`/api/accounts/${f.accountId}/trash`, { method: 'POST', body: JSON.stringify({ fileId: f.id }) });
        moved++;
      } catch (e) {
        setError(`${f.name}: ${e instanceof Error ? e.message : 'not moved'}`);
      }
    }
    setDone(`Moved ${moved} to Trash.`);
    setBusy(false);
    setReload((n) => n + 1);
    onChanged();
  };

  return (
    <section id="all-files" aria-labelledby="all-files-title" className="px-3 sm:px-6 pb-14 scroll-mt-20">
      <h2 id="all-files-title" className="text-4xl">Already in your drives</h2>
      <p className="mt-2 mb-4 text-[15px]">Files you own in your connected drives, biggest first. Files you added through UCSS are in “Your files” above.</p>
      <div className="space-y-4">
        <input className="field w-full" type="search" aria-label="Search by name" placeholder="Search by name" value={search} onChange={(e) => setSearch(e.target.value)} />
        {error && <Problem>{error}</Problem>}
        {done && <p role="status" className="note">{done} Space comes back after you <a className="underline" href="https://drive.google.com/drive/trash" target="_blank" rel="noreferrer">empty the Trash</a> for that account.</p>}
        {data?.drives.filter((d) => d.problem || (!search && d.count === 0)).map((d) => (
          <p key={d.email} className="note break-words">{d.email}: {d.problem ?? 'nothing to show. If you connected this drive before, connect it again from Drives and allow Drive access.'}</p>
        ))}
        {!data && !error && <p>Reading your drives…</p>}
        {data && data.files.length === 0 && <p>No files found.</p>}
        <ul className="divide-y-2 divide-quay bg-white rounded-lg px-3">
          {data?.files.slice(0, shown).map((f) => (
            <li key={key(f)} className="flex items-center gap-3 py-2">
              <label className="flex items-center gap-3 min-w-0 grow cursor-pointer">
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={picked.has(key(f))} onChange={() => setPicked((old) => { const next = new Set(old); if (!next.delete(key(f))) next.add(key(f)); return next; })} />
                <span className="min-w-0">
                  <span className="block font-bold truncate" title={f.name}>{f.name}</span>
                  <span className="block text-sm truncate">{formatBytes(f.bytes)} · {f.email}</span>
                </span>
              </label>
              {f.link && <a className="underline text-sm shrink-0" href={f.link} target="_blank" rel="noreferrer">Open</a>}
            </li>
          ))}
        </ul>
        {data && data.files.length > shown && <button className="btn btn-plain w-full" onClick={() => setShown((n) => n + 50)}>Show more ({data.files.length - shown} left)</button>}
        {chosen.length > 0 && (
          <div className="sticky bottom-0 bg-white py-2">
            <button className="btn btn-ink w-full" disabled={busy} onClick={bin}>{busy ? 'Moving…' : `Move ${chosen.length} to Trash (${formatBytes(chosenBytes)})`}</button>
          </div>
        )}
      </div>
    </section>
  );
};
