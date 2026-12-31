import React, { useEffect, useState } from 'react';
import { api, formatBytes } from '../lib/api';
import { Problem } from './Sheet';

interface DriveFile { id: string; accountId: string; email: string; name: string; bytes: number; link: string | null; copy: string | null; extra: boolean; added: boolean; theirs: boolean }
interface Listing { locked: string[]; problems: string[]; files: DriveFile[] }

const key = (f: DriveFile) => `${f.accountId}:${f.id}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Everything UCSS can see in the drives: search it, find duplicates, move things to Trash. */
export const DriveFiles: React.FC<{ drives: string; isSample: boolean; onChanged: () => void }> = ({ drives, isSample, onChanged }) => {
  const [data, setData] = useState<Listing | null>(null);
  const [search, setSearch] = useState('');
  const [copiesOnly, setCopiesOnly] = useState(false);
  const [shown, setShown] = useState(25);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let stale = false;
    api.request<Listing>('/api/accounts/files')
      .then((res) => { if (!stale) { setData(res.data); setPicked(new Set()); } })
      .catch((e) => { if (!stale) setError(e instanceof Error ? e.message : 'Your drives could not be read'); });
    return () => { stale = true; };
  }, [drives, reload]); // a newly connected or unlocked drive is read straight away

  const all = data?.files ?? [];
  const extras = all.filter((f) => f.extra);
  const needle = search.trim().toLowerCase();
  const onlyCopies = copiesOnly && extras.length > 0; // once the spares are gone, show everything again
  const list = all.filter((f) => (!needle || f.name.toLowerCase().includes(needle)) && (!onlyCopies || f.copy));
  if (onlyCopies) list.sort((x, y) => y.bytes - x.bytes || x.copy!.localeCompare(y.copy!));
  list.sort((x, y) => Number(x.theirs) - Number(y.theirs)); // what can be binned comes first
  const mine = all.filter((f) => !f.theirs).length;
  const chosen = all.filter((f) => picked.has(key(f)));
  const size = (files: DriveFile[]) => files.reduce((sum, f) => sum + f.bytes, 0);

  const pickOld = async (email: string) => {
    setError('');
    try {
      sessionStorage.setItem('ucss_pick_for', email); // checked when Google sends us back
      const res = await api.request<{ url: string }>(`/api/oauth/google/connect?pick=1&email=${encodeURIComponent(email)}`);
      window.location.href = res.data.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Google could not be opened');
    }
  };

  const bin = async () => {
    // Say so when a choice would leave no copy at all.
    const gone = new Set(chosen.filter((f) => f.copy && all.filter((o) => o.copy === f.copy).every((o) => picked.has(key(o)))).map((f) => f.copy)).size;
    const warning = (gone > 0 ? ` This includes EVERY copy of ${plural(gone, 'file')}.` : '') + (chosen.some((f) => f.added) ? ' Ones added through UCSS also leave “Your files”.' : '');
    const names = chosen.slice(0, 8).map((f) => f.name).join('\n') + (chosen.length > 8 ? `\nand ${chosen.length - 8} more` : ''); // a search can hide ticked files
    if (!window.confirm(`Move ${plural(chosen.length, 'file')} to Trash?\n\n${names}\n\n${warning}${isSample ? '' : ' You can restore them in Google Drive for 30 days.'}`)) return;
    setBusy(true); setError(''); setDone('');
    let moved = 0;
    let lastProblem = '';
    for (const f of chosen) {
      try {
        await api.request(`/api/accounts/${f.accountId}/trash`, { method: 'POST', body: JSON.stringify({ fileId: f.id }) });
        moved++;
      } catch (e) {
        lastProblem = `${f.name}: ${e instanceof Error ? e.message : 'not moved'}`;
      }
    }
    if (moved < chosen.length) setError(`${chosen.length - moved} not moved. ${lastProblem}`);
    setDone(`Moved ${moved} to Trash.`);
    setBusy(false);
    setReload((n) => n + 1);
    onChanged();
  };

  return (
    <section id="all-files" aria-labelledby="all-files-title" className="px-3 sm:px-6 pb-14 scroll-mt-20">
      <h2 id="all-files-title" className="text-4xl">Already in your drives</h2>
      <p className="mt-2 mb-4 text-[15px]">{isSample ? 'Pretend files in these drives. Identical ones are marked as duplicates.' : 'What UCSS can see in your drives, biggest first. Identical files are marked as duplicates.'}</p>
      <div className="space-y-4">
        {error && <Problem>{error}</Problem>}
        {done && <p role="status" className="note">{done}{!isSample && <> Space comes back after you <a className="underline" href="https://drive.google.com/drive/trash" target="_blank" rel="noreferrer">empty the Trash</a> for that account.</>}</p>}
        {data?.problems.map((p) => <p key={p} className="note break-words">{p}</p>)}
        {data && data.locked.length > 0 && (
          <div className="bg-white rounded-lg border-2 border-ink p-4 space-y-2">
            <p className="text-[15px]">UCSS sees its own uploads in {data.locked.length === 1 ? 'this drive' : 'these drives'}. To check older files too, pick them in Google’s file window. UCSS can reach only the ones you pick. Pick files you own: ones shared with you use none of your space.</p>
            {data.locked.map((email) => (
              <div key={email} className="flex flex-wrap items-center gap-3">
                <span className="font-bold break-all">{email}</span>
                <button className="btn btn-ink" onClick={() => pickOld(email)}>Pick old files</button>
              </div>
            ))}
          </div>
        )}
        {!data && !error && <p>Reading your drives…</p>}
        {data && (
          <div className="bg-white rounded-lg border-2 border-ink p-4 flex flex-wrap items-center gap-3">
            <p className="mr-auto text-[15px]">{extras.length > 0
              ? <><strong>{plural(extras.length, 'spare copy', 'spare copies')}</strong> using {formatBytes(size(extras))}. The oldest of each is kept.</>
              : mine === 0 && all.length > 0
              ? <><strong>Nothing here can be deleted yet.</strong> Other people own these files, and Google lets only the owner delete a file. Pick or add one of your own.</>
              : <><strong>No duplicates found</strong> among {plural(mine, 'file')} of yours.</>}</p>
            <button className="btn btn-plain" onClick={() => setReload((n) => n + 1)}>Check again</button>
            {extras.length > 0 && <>
              <button className="btn btn-plain" aria-pressed={onlyCopies} onClick={() => { setCopiesOnly(!copiesOnly); setShown(25); }}>{onlyCopies ? 'Show all files' : 'See duplicates'}</button>
              <button className="btn btn-main" onClick={() => { setPicked(new Set(extras.map(key))); setCopiesOnly(true); setSearch(''); }}>Tick the spare copies</button>
            </>}
          </div>
        )}
        {all.length > 0 && <input className="field w-full" type="search" aria-label="Search files in your drives by name" placeholder="Search by name" value={search} onChange={(e) => { setSearch(e.target.value); setShown(25); }} />}
        {data && list.length === 0 && all.length > 0 && <p>No files found.</p>}
        {list.length > 0 && (
          <ul className="divide-y-2 divide-quay bg-white rounded-lg px-3">
            {list.slice(0, shown).map((f) => (
              <li key={key(f)} className="flex items-center gap-3 py-2">
                <label className={`flex items-center gap-3 min-w-0 grow ${f.theirs ? '' : 'cursor-pointer'}`}>
                  {f.theirs ? <span className="w-5 shrink-0" aria-hidden="true" /> : <input type="checkbox" className="h-5 w-5 shrink-0" checked={picked.has(key(f))} onChange={() => setPicked((old) => { const next = new Set(old); if (!next.delete(key(f))) next.add(key(f)); return next; })} />}
                  <span className="min-w-0">
                    <span className="block font-bold truncate" title={f.name}>{f.name}</span>
                    <span className="block text-sm break-words">{f.theirs ? 'Owned by someone else: only they can delete it. Uses none of your space' : formatBytes(f.bytes)} · {f.email}{f.added && ' · added through UCSS'}{f.copy && <strong> · {f.extra ? 'spare copy' : 'copy to keep'}</strong>}</span>
                  </span>
                </label>
                {f.link && <a className="underline text-sm shrink-0" href={f.link} target="_blank" rel="noreferrer">Open</a>}
              </li>
            ))}
          </ul>
        )}
        {list.length > shown && <button className="btn btn-plain w-full" onClick={() => setShown((n) => n + 50)}>Show more ({list.length - shown} left)</button>}
        {chosen.length > 0 && (
          <div className="sticky bottom-0 py-2">
            <button className="btn btn-ink w-full" disabled={busy} onClick={bin}>{busy ? 'Moving…' : `Move ${chosen.length} to Trash (${formatBytes(size(chosen))})`}</button>
          </div>
        )}
      </div>
    </section>
  );
};
