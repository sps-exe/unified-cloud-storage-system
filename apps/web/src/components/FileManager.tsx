import React, { useEffect, useRef, useState } from 'react';
import { Search, Upload, Download, Edit2, Trash2, Eye, ChevronLeft, ChevronRight, Copy, Check, X, Link2, Folder } from './icons';
import { api, copyText, formatBytes, RequestError } from '../lib/api';
import { hullColor, kindOf } from '../lib/kinds';
import { useToast } from './Toast';
import { FilePreviewModal } from './FilePreviewModal';
import { Problem, Sheet } from './Sheet';
import type { Story } from './StoryStrip';
import type { FileDto, DriveAccountDetailDto, PaginationMeta } from '@ucss/shared';

interface FileManagerProps {
  files: FileDto[];
  meta: PaginationMeta;
  accounts: DriveAccountDetailDto[];
  search: string;
  onSearchChange: (val: string) => void;
  selectedAccount: string;
  onAccountChange: (val: string) => void;
  selectedMime: string;
  onMimeChange: (val: string) => void;
  sortBy: string;
  sortOrder: 'asc' | 'desc';
  onSortChange: (sortBy: string, sortOrder: 'asc' | 'desc') => void;
  page: number;
  onPageChange: (newPage: number) => void;
  onOpenUpload: () => void;
  onRefresh: () => void;
  tell: (story: Story) => void;
  isLoading: boolean;
  allNames: string[];
  onDeleted: (filename: string) => void;
}

const KINDS = [
  { label: 'All', value: '' },
  { label: 'Documents', value: 'application/pdf,text/,application/msword,application/vnd.openxmlformats*,application/vnd.ms-*' },
  { label: 'Images', value: 'image/' },
  { label: 'Videos', value: 'video/' },
  { label: 'Archives', value: 'application/zip,application/x-zip-compressed,application/x-tar,application/gzip,application/x-7z-compressed,application/vnd.rar' },
  { label: 'Audio', value: 'audio/' },
];

/** An empty pallet: the place where the first container will stand. */
const EmptyPallet = () => (
  <svg viewBox="0 0 160 90" className="mx-auto mb-4 h-20" aria-hidden>
    <rect x="30" y="8" width="100" height="56" rx="3" fill="none" stroke="#101b3a" strokeWidth="3" strokeDasharray="8 7" />
    <path d="M14 68h132v7H14zM22 75h16v10H22zM72 75h16v10H72zM122 75h16v10h-16z" fill="#ffc21a" stroke="#101b3a" strokeWidth="3" />
  </svg>
);

export const FileManager: React.FC<FileManagerProps> = ({
  files, meta, accounts, search, onSearchChange, selectedAccount, onAccountChange, selectedMime, onMimeChange,
  sortBy, sortOrder, onSortChange, page, onPageChange, onOpenUpload, onRefresh, tell, isLoading, allNames, onDeleted,
}) => {
  const toast = useToast();
  const [typed, setTyped] = useState(search);
  const [copied, setCopied] = useState('');
  const [renaming, setRenaming] = useState<FileDto | null>(null);
  const [newName, setNewName] = useState('');
  const [deleting, setDeleting] = useState<FileDto | null>(null);
  const [preview, setPreview] = useState<FileDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState<{ file: FileDto; url: string; until: string } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [deletingMany, setDeletingMany] = useState(false);
  const chosen = files.filter((f) => picked.includes(f.id)); // only what is on screen can be acted on

  // Folder uploads are saved as “photos/sub/a.jpg”; the parts before a slash become buttons.
  // shortcut: built from the newest 100 names and opened with the name search; give folders their own query if lists grow past that.
  const inside = search.endsWith('/') ? search : '';
  const folders = [...new Set(allNames.filter((n) => n.startsWith(inside) && n.slice(inside.length).includes('/')).map((n) => inside + n.slice(inside.length).split('/')[0] + '/'))].sort();

  const change = useRef(onSearchChange); // a running upload re-renders often and must not restart the wait below
  change.current = onSearchChange;
  useEffect(() => { setTyped(search); }, [search]);
  useEffect(() => {
    if (typed === search) return;
    const wait = setTimeout(() => change.current(typed), 250);
    return () => clearTimeout(wait);
  }, [typed, search]);

  const driveIndex = (id: string) => accounts.findIndex((a) => a.id === id);
  const filtered = Boolean(search || selectedAccount || selectedMime);

  const copyHash = async (hash: string) => {
    if (!(await copyText(hash))) return toast.error('The browser did not allow copying');
    setCopied(hash);
    toast.success('Copied the fingerprint (SHA-256). Two files with the same one are exactly the same.');
    setTimeout(() => setCopied(''), 2000);
  };
  const download = (file: FileDto) => {
    api.download(file.id)
      .then(() => toast.info(`Fetching ${file.displayFilename} from ${file.driveAccountEmail}`))
      .catch((err) => { toast.error(`Download failed. ${err.message}`); onRefresh(); });
  };
  const share = (file: FileDto) => {
    api.shareUrl(file.id)
      .then(({ url, expiresAt }) => setSharing({ file, url, until: new Date(expiresAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) }))
      .catch((err) => toast.error(`No link was made. ${err.message}`));
  };
  const stopSharing = (file: FileDto) => {
    api.request(`/api/files/${file.id}/share`, { method: 'DELETE' })
      .then(() => { setSharing(null); toast.success(`Every link to ${file.displayFilename} is switched off.`); })
      .catch((err) => toast.error(err.message));
  };
  const downloadMany = async () => {
    toast.info(`Fetching ${chosen.length} files. If the browser asks, allow several downloads.`);
    for (const file of chosen) {
      await api.download(file.id).catch((err) => toast.error(`${file.displayFilename} did not download. ${err.message}`));
      await new Promise((done) => setTimeout(done, 600)); // browsers drop downloads fired all at once
    }
    setPicked([]);
  };
  const removeMany = () => {
    void attempt(async () => {
      let done = 0;
      const stuck: string[] = [];
      for (const file of chosen) {
        try {
          await api.request(`/api/files/${file.id}`, { method: 'DELETE' });
          onDeleted(file.displayFilename);
          done += 1;
        } catch {
          stuck.push(file.displayFilename);
        }
      }
      setPicked([]);
      setDeletingMany(false);
      tell(stuck.length === 0
        ? { tone: 'good', what: `${done} ${done === 1 ? 'file is' : 'files are'} deleted.`, why: 'UCSS skips the Google bin, so the space is free at once.', without: 'You would open each account and delete them there.' }
        : { tone: 'bad', what: `${done} deleted. ${stuck.length} stayed: ${stuck.join(', ')}.`, why: 'Its drive did not delete it, so it is still in your list.', without: 'You would not know which copies were still using space.' });
    });
  };
  const attempt = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work');
    } finally {
      setBusy(false);
    }
  };
  const rename = (e: React.FormEvent) => {
    e.preventDefault();
    const file = renaming;
    const name = newName.trim();
    if (!file || !name) return;
    if (name === file.displayFilename) return setRenaming(null);
    void attempt(async () => {
      await api.request(`/api/files/${file.id}`, { method: 'PATCH', body: JSON.stringify({ displayFilename: name }) });
      setRenaming(null);
      tell({ tone: 'good', what: `${file.displayFilename} is now called ${name}.`, why: 'Only the name changed. The file did not move and nothing was uploaded again.', without: 'You would first have to find out which Google account holds it.' });
    });
  };
  const remove = (force = false) => {
    const file = deleting;
    if (!file) return;
    void attempt(async () => {
      const answer = await api.request<{ message: string }>(`/api/files/${file.id}${force ? '?force=1' : ''}`, { method: 'DELETE' })
        .catch((e) => { if (e instanceof RequestError && e.status === 404) return null; throw e; });
      setDeleting(null);
      onDeleted(file.displayFilename);
      if (!answer) return tell({ tone: 'plain', what: `${file.displayFilename} was already deleted.`, why: 'It was removed somewhere else, for example in another tab.', without: 'You would keep seeing a file that is not there.' });
      const { data } = answer;
      const clean = data.message === 'File deleted successfully';
      tell(clean
        ? { tone: 'good', what: `${file.displayFilename} is deleted. ${formatBytes(file.sizeBytes)} is free again on ${file.driveAccountEmail}.`, why: 'UCSS skips the Google bin, because files in the bin still use up space.', without: 'You would delete it, then wonder why the drive is still full.' }
        : { tone: 'bad', what: `${file.displayFilename} left your list, but its drive did not answer.`, why: data.message, without: 'The leftover copy would keep using space without anyone telling you.' });
    });
  };

  return (
    <section id="files" aria-labelledby="files-title" className="px-3 sm:px-6 pt-8 pb-14">
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="files-title" className="text-4xl mr-auto">Your files</h2>
          {accounts.length > 0 && <><div className="relative w-full sm:w-80 order-last sm:order-none">
            <Search className="absolute left-3.5 top-3 h-5 w-5" />
            <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search every drive at once" aria-label="Search every drive at once" className="field !pl-11" maxLength={200} />
          </div>
          <button onClick={onOpenUpload} className="btn btn-main"><Upload className="h-5 w-5" />Add files</button></>}
        </div>

        {accounts.length > 0 && <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap gap-1.5 max-w-full py-1 px-0.5 mr-auto" role="group" aria-label="Kind of file">
            {KINDS.map((k) => (
              <button key={k.label} aria-pressed={selectedMime === k.value} onClick={() => onMimeChange(k.value)}
                className={`h-11 px-4 rounded-md font-bold text-[15px] whitespace-nowrap shrink-0 transition-colors ${selectedMime === k.value ? 'bg-ink text-white' : 'bg-white hover:bg-signal'}`}>{k.label}</button>
            ))}
          </div>
          <select value={selectedAccount} onChange={(e) => onAccountChange(e.target.value)} aria-label="Drive" className="field !w-auto max-w-full grow sm:grow-0">
            <option value="">Every drive</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.googleEmail}</option>)}
          </select>
          <select value={`${sortBy}-${sortOrder}`} aria-label="Order" className="field !w-auto grow sm:grow-0"
            onChange={(e) => { const [by, order] = e.target.value.split('-'); onSortChange(by!, order as 'asc' | 'desc'); }}>
            <option value="createdAt-desc">Newest first</option>
            <option value="createdAt-asc">Oldest first</option>
            <option value="name-asc">Name, A to Z</option>
            <option value="name-desc">Name, Z to A</option>
            <option value="size-desc">Biggest first</option>
            <option value="size-asc">Smallest first</option>
          </select>
        </div>}

        {(folders.length > 0 || inside) && (
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Folders">
            {inside && <button className="h-11 px-4 rounded-md font-bold text-[15px] bg-ink text-white inline-flex items-center gap-2" onClick={() => onSearchChange(inside.slice(0, inside.slice(0, -1).lastIndexOf('/') + 1))}><ChevronLeft className="h-5 w-5" />Out of {inside}</button>}
            {folders.map((path) => (
              <button key={path} className="h-11 px-4 rounded-md font-bold text-[15px] bg-signal hover:brightness-105 inline-flex items-center gap-2 [overflow-wrap:anywhere]" onClick={() => onSearchChange(path)}><Folder className="h-5 w-5 shrink-0" />{path.slice(inside.length, -1)}</button>
            ))}
          </div>
        )}

        {chosen.length > 0 && (
          <div className="sticky top-2 z-10 mt-4 bg-ink text-white rounded-lg px-4 py-2 flex flex-wrap items-center gap-2">
            <p className="font-bold mr-auto">{chosen.length} selected</p>
            <button className="btn btn-plain" onClick={() => setPicked(files.map((f) => f.id))}>Select all here</button>
            <button className="btn btn-plain" onClick={() => void downloadMany()}><Download className="h-5 w-5" />Download</button>
            <button className="btn btn-main" onClick={() => { setError(null); setDeletingMany(true); }}><Trash2 className="h-5 w-5" />Delete</button>
            <button className="btn btn-plain" onClick={() => setPicked([])} aria-label="Select none"><X className="h-5 w-5" /></button>
          </div>
        )}

        {files.length === 0 ? (
          <div className="mt-5 bg-white rounded-lg px-6 py-14 text-center">
            {isLoading ? <p className="display text-3xl">Looking on every drive</p> : filtered ? (
              <>
                <p className="display text-3xl">Nothing matches</p>
                <p className="note mt-2">UCSS looked at the names on every drive you connected.</p>
                <button className="btn btn-ink mt-5" onClick={() => { onSearchChange(''); onAccountChange(''); onMimeChange(''); }}><X className="h-5 w-5" />Show all files</button>
              </>
            ) : (
              <>
                <EmptyPallet />
                <p className="display text-3xl">No files yet</p>
                <p className="note mt-2">{accounts.length === 0 ? 'Connect a drive first, then add a file.' : 'Add one and watch where it goes. You can also drop files anywhere on this page.'}</p>
              </>
            )}
          </div>
        ) : (
          <ul className={`mt-5 bg-white rounded-lg divide-y-2 divide-quay transition-opacity ${isLoading ? 'opacity-60' : ''}`} aria-busy={isLoading}>
            {files.map((file) => {
              const kind = kindOf(file.displayFilename, file.mimeType);
              const index = driveIndex(file.driveAccountId);
              return (
                <li key={file.id} className="grid grid-cols-[auto_1fr] lg:grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 sm:gap-x-4 px-3 sm:px-4 py-2.5">
                  <label className="flex items-center gap-2 cursor-pointer" title="Select">
                  <input type="checkbox" className="h-5 w-5 shrink-0 accent-[#101b3a] cursor-pointer" checked={picked.includes(file.id)} aria-label={`Select ${file.displayFilename}`}
                    onChange={(e) => setPicked(e.target.checked ? [...picked, file.id] : picked.filter((id) => id !== file.id))} />
                  <span className="h-11 w-14 grid place-items-center border-2 border-ink rounded-sm" title={kind.label} style={{ color: kind.text, backgroundColor: kind.color, backgroundImage: 'repeating-linear-gradient(90deg,rgb(16 27 58/.16) 0 2px,transparent 2px 9px)' }}><kind.Icon className="h-5 w-5" /></span>
                  </label>
                  <div className="min-w-0">
                    <button onClick={() => setPreview(file)} className="block max-w-full text-left font-bold text-[16px] hover:underline underline-offset-4 decoration-2 py-1.5 line-clamp-2 sm:line-clamp-1 [overflow-wrap:anywhere]" title={file.displayFilename}>{file.displayFilename}</button>
                    <p className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-sm text-ink-soft">
                      <span className="tabular-nums">{formatBytes(file.sizeBytes)}</span>
                      <span className="inline-flex items-center gap-1.5 min-w-0"><span className="h-3 w-4 border border-ink shrink-0" style={{ background: hullColor(index) }} /><span className="truncate max-w-[210px]" title={file.driveAccountEmail}>{file.driveAccountEmail}</span></span>
                      <span>{new Date(file.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                      {file.checksumSha256 && (
                        <button className="hidden md:inline-flex items-center gap-1 min-h-[28px] hover:text-ink hover:underline" onClick={() => copyHash(file.checksumSha256!)} title="Copy the fingerprint (SHA-256) of this file">
                          fingerprint {file.checksumSha256.slice(0, 8)}{copied === file.checksumSha256 ? <Check className="h-3.5 w-3.5 text-go" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                      )}
                      {file.originalFilename !== file.displayFilename && !file.displayFilename.endsWith(`/${file.originalFilename}`) && <span className="hidden xl:inline truncate max-w-[260px]">was {file.originalFilename}</span>}
                    </p>
                  </div>
                  <div className="col-start-2 lg:col-start-3 flex -ml-3 lg:ml-0">
                    <button className="icon-btn" onClick={() => setPreview(file)} aria-label={`Look at ${file.displayFilename}`} title="Look at it"><Eye className="h-5 w-5" /></button>
                    <button className="icon-btn" onClick={() => download(file)} aria-label={`Download ${file.displayFilename}`} title="Download"><Download className="h-5 w-5" /></button>
                    <button className="icon-btn" onClick={() => share(file)} aria-label={`Share ${file.displayFilename}`} title="Share by link"><Link2 className="h-5 w-5" /></button>
                    <button className="icon-btn" onClick={() => { setError(null); setRenaming(file); setNewName(file.displayFilename); }} aria-label={`Rename ${file.displayFilename}`} title="Rename"><Edit2 className="h-5 w-5" /></button>
                    <button className="icon-btn hover:!bg-crane-pale" onClick={() => { setError(null); setDeleting(file); }} aria-label={`Delete ${file.displayFilename}`} title="Delete"><Trash2 className="h-5 w-5" /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {meta.totalPages > 1 && (
          <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-3">
            <p className="text-[15px] tabular-nums">{(page - 1) * meta.pageSize + 1} to {Math.min(page * meta.pageSize, meta.total)} of {meta.total} files</p>
            <div className="flex items-center gap-2 tabular-nums">
              <button className="icon-btn bg-white" onClick={() => onPageChange(page - 1)} disabled={page <= 1} aria-label="Previous page"><ChevronLeft className="h-5 w-5" /></button>
              <span className="font-bold px-1">{page} of {meta.totalPages}</span>
              <button className="icon-btn bg-white" onClick={() => onPageChange(page + 1)} disabled={page >= meta.totalPages} aria-label="Next page"><ChevronRight className="h-5 w-5" /></button>
            </div>
          </nav>
        )}
      </div>

      {renaming && (
        <Sheet title="Rename" onClose={() => setRenaming(null)} width={480}>
          <form onSubmit={rename} className="space-y-4">
            <div><label className="label" htmlFor="new-name">New name</label><input id="new-name" data-autofocus className="field" value={newName} maxLength={1000} onChange={(e) => setNewName(e.target.value)} onFocus={(e) => e.target.setSelectionRange(0, e.target.value.lastIndexOf('.') > 0 ? e.target.value.lastIndexOf('.') : e.target.value.length)} /></div>
            {renaming.displayFilename.endsWith('.enc') && !newName.trim().endsWith('.enc') && <Problem>Keep “.enc” at the end. It tells UCSS that this file is locked.</Problem>}
            {error && <Problem>{error}</Problem>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" className="btn btn-plain" onClick={() => setRenaming(null)}>Cancel</button>
              <button type="submit" className="btn btn-main" disabled={busy || !newName.trim()}>{busy ? 'Renaming' : 'Rename'}</button>
            </div>
          </form>
        </Sheet>
      )}
      {deleting && (
        <Sheet title="Delete this file?" onClose={() => setDeleting(null)} width={480} tone="bg-crane-pale">
          <p className="text-[15px] leading-relaxed [overflow-wrap:anywhere]"><strong>{deleting.displayFilename}</strong> is removed from {deleting.driveAccountEmail} for good. It does not go to a bin, and nobody can bring it back.</p>
          {error && <div className="mt-3"><Problem>{error}</Problem></div>}
          {error && <button className="mt-2 font-bold underline underline-offset-4 min-h-[44px]" onClick={() => remove(true)} disabled={busy}>Remove it from the list anyway (the copy stays on the drive)</button>}
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <button className="btn btn-plain" onClick={() => setDeleting(null)}>Keep it</button>
            <button className="btn btn-main" onClick={() => remove()} disabled={busy}><Trash2 className="h-5 w-5" />{busy ? 'Deleting' : 'Delete for good'}</button>
          </div>
        </Sheet>
      )}
      {sharing && (
        <Sheet title="Share by link" onClose={() => setSharing(null)} width={520}>
          <p className="text-[15px] leading-relaxed [overflow-wrap:anywhere]">Anyone with this link can download <strong>{sharing.file.displayFilename}</strong>. No account needed. It works until {sharing.until}.</p>
          {sharing.file.displayFilename.endsWith('.enc') && <div className="mt-3"><Problem>This file is locked. They get the locked copy and cannot open it.</Problem></div>}
          <label className="label mt-4" htmlFor="share-url">Link</label>
          <input id="share-url" className="field" readOnly value={sharing.url} onFocus={(e) => e.target.select()} />
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <button className="btn btn-plain" onClick={() => stopSharing(sharing.file)}>Stop sharing</button>
            <button className="btn btn-main" data-autofocus onClick={() => void copyText(sharing.url).then((ok) => (ok ? toast.success('Link copied.') : toast.error('The browser did not allow copying. Select the link and copy it.')))}><Copy className="h-5 w-5" />Copy link</button>
          </div>
        </Sheet>
      )}
      {deletingMany && (
        <Sheet title={`Delete ${chosen.length} ${chosen.length === 1 ? 'file' : 'files'}?`} onClose={() => setDeletingMany(false)} width={480} tone="bg-crane-pale">
          <ul className="text-[15px] font-semibold max-h-48 overflow-y-auto [overflow-wrap:anywhere]">{chosen.map((f) => <li key={f.id}>{f.displayFilename}</li>)}</ul>
          <p className="mt-3 text-[15px]">They are removed from their drives for good. Nobody can bring them back.</p>
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <button className="btn btn-plain" onClick={() => setDeletingMany(false)}>Keep them</button>
            <button className="btn btn-main" onClick={removeMany} disabled={busy}><Trash2 className="h-5 w-5" />{busy ? 'Deleting' : 'Delete for good'}</button>
          </div>
        </Sheet>
      )}
      {preview && <FilePreviewModal file={preview} onClose={() => setPreview(null)} onTrouble={onRefresh} />}
    </section>
  );
};
