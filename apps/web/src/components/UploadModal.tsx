import React, { useEffect, useRef, useState } from 'react';
import { X, Upload, File as FileIcon, Lock, Folder } from './icons';
import { formatBytes } from '../lib/api';
import { extractFilesFromDataTransfer, type QueuedFile } from '../lib/file-tree';
import { kindOf } from '../lib/kinds';
import { Problem, Sheet } from './Sheet';
import type { UploadItem } from '../lib/use-uploads';
import type { DriveAccountDetailDto } from '@ucss/shared';

interface UploadModalProps {
  onClose: () => void;
  accounts: DriveAccountDetailDto[];
  initialFiles: QueuedFile[];
  maxUploadBytes?: number;
  onStart: (items: UploadItem[]) => void;
}

export const UploadModal: React.FC<UploadModalProps> = ({ onClose, accounts, initialFiles, maxUploadBytes, onStart }) => {
  const [queue, setQueue] = useState<QueuedFile[]>(initialFiles);
  const [displayName, setDisplayName] = useState(initialFiles.length === 1 ? initialFiles[0]!.relativePath : '');
  const [driveId, setDriveId] = useState('auto');
  const [lock, setLock] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [repeat, setRepeat] = useState('');
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  useEffect(() => { folderInput.current?.setAttribute('webkitdirectory', ''); }, [queue.length]);

  const choose = (files: QueuedFile[]) => {
    if (files.length === 0) return;
    setQueue(files);
    setDisplayName(files.length === 1 ? files[0]!.relativePath : '');
  };
  const fromInput = (list: FileList | null) => choose(Array.from(list ?? []).map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })));

  const drives = accounts.filter((a) => a.status === 'ACTIVE').sort((a, b) => Number(b.usableBytes) - Number(a.usableBytes));
  const best = drives[0];
  const target = drives.find((d) => d.id === driveId) ?? best;
  const total = queue.reduce((sum, q) => sum + q.file.size, 0);
  const biggest = queue.reduce<QueuedFile | null>((top, q) => (!top || q.file.size > top.file.size ? q : top), null);

  const problem = !best ? 'Connect a drive first. Without one there is no place to put a file.'
    : biggest && maxUploadBytes && biggest.file.size > maxUploadBytes ? `${biggest.file.name} is ${formatBytes(biggest.file.size)}. The biggest file allowed here is ${formatBytes(maxUploadBytes)}.`
    : biggest && target && biggest.file.size > Number(target.usableBytes) ? `${biggest.file.name} is ${formatBytes(biggest.file.size)}, but ${driveId === 'auto' ? 'the drive with the most room' : 'this drive'} can take ${formatBytes(target.usableBytes)}. UCSS never cuts a file into pieces.`
    : null;
  // With several files the ones that fit still go; with one, or none that fits, there is nothing to send.
  const fits = queue.filter((q) => (!maxUploadBytes || q.file.size <= maxUploadBytes) && (!target || q.file.size <= Number(target.usableBytes))).length;
  const lockProblem = lock && (passphrase.trim().length < 8 ? 'Use at least 8 characters.' : passphrase !== repeat ? 'The two passphrases are not the same yet.' : null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (queue.length === 0 || !best || lockProblem || fits === 0) return;
    onStart(queue.map((q) => ({
      ...q,
      ...(queue.length === 1 && displayName.trim() ? { displayName: displayName.trim() } : {}),
      ...(driveId !== 'auto' ? { driveId } : {}),
      ...(lock ? { passphrase: passphrase.trim() } : {}),
    })));
    onClose();
  };

  return (
    <Sheet title="Add files" onClose={onClose} width={620} intro={queue.length === 0 ? 'Pick files, or a whole folder. UCSS finds a drive with room for each one.' : `${queue.length} ${queue.length === 1 ? 'file' : 'files'}, ${formatBytes(total)}`}>
      <form onSubmit={submit} className="space-y-5">
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => fromInput(e.target.files)} />
        <input ref={folderInput} type="file" multiple hidden onChange={(e) => fromInput(e.target.files)} />
        {queue.length === 0 ? (
          <div
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={async (e) => { e.preventDefault(); e.stopPropagation(); setOver(false); choose(await extractFilesFromDataTransfer(e.dataTransfer)); }}
            className={`rounded-lg border-[3px] border-dashed border-ink px-5 py-9 text-center transition-colors ${over ? 'bg-signal' : 'bg-quay'}`}
          >
            <p className="display text-2xl">Drop them here</p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <button type="button" className="btn btn-main" onClick={() => fileInput.current?.click()}><FileIcon className="h-5 w-5" />Choose files</button>
              <button type="button" className="btn btn-plain" onClick={() => folderInput.current?.click()}><Folder className="h-5 w-5" />Choose a folder</button>
            </div>
          </div>
        ) : (
          <>
            <ul className="max-h-52 overflow-y-auto rounded-lg border-2 border-ink divide-y-2 divide-quay">
              {queue.map((q, i) => {
                const kind = kindOf(q.file.name, q.file.type);
                return (
                  <li key={i} className="flex items-center gap-3 pl-3 pr-1 min-h-[48px]">
                    <span className="h-7 w-9 grid place-items-center border-2 border-ink rounded-sm shrink-0" style={{ background: kind.color }}><kind.Icon className="h-4 w-4" /></span>
                    <span className="grow min-w-0 text-[15px] line-clamp-2 break-all" title={q.relativePath}>{q.relativePath}</span>
                    <span className="text-sm text-ink-soft tabular-nums whitespace-nowrap">{formatBytes(q.file.size)}</span>
                    <button type="button" className="icon-btn shrink-0" aria-label={`Leave out ${q.file.name}`} onClick={() => { const rest = queue.filter((_, n) => n !== i); setQueue(rest); setDisplayName(rest.length === 1 ? rest[0]!.relativePath : ''); }}><X className="h-4 w-4" /></button>
                  </li>
                );
              })}
            </ul>
            {queue.length === 1 && (
              <div>
                <label className="label" htmlFor="up-name">Name in UCSS</label>
                <input id="up-name" className="field" value={displayName} maxLength={1000} onChange={(e) => setDisplayName(e.target.value)} placeholder={queue[0]!.file.name} />
              </div>
            )}
            {best && (
              <div>
                <label className="label" htmlFor="up-drive">Which drive</label>
                <select id="up-drive" className="field" value={driveId} onChange={(e) => setDriveId(e.target.value)}>
                  <option value="auto">Automatic: the one with the most room (now {best.googleEmail})</option>
                  {drives.map((d) => <option key={d.id} value={d.id}>{d.googleEmail}, room for {formatBytes(d.usableBytes)}</option>)}
                </select>
              </div>
            )}
            <div className={`rounded-lg border-2 border-ink p-4 transition-colors ${lock ? 'bg-ink text-white' : 'bg-quay'}`}>
              <label className="flex items-start gap-3 cursor-pointer min-h-[44px]">
                <input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} className="mt-1 h-6 w-6 accent-crane shrink-0" />
                <span>
                  <span className="font-bold flex items-center gap-2"><Lock className="h-4 w-4" />Lock before it leaves this computer</span>
                  <span className={`block text-sm mt-0.5 ${lock ? 'text-white/85' : 'text-ink-soft'}`}>Google and this server only ever see scrambled bytes. If you forget the passphrase, nobody can open the file again.</span>
                </span>
              </label>
              {lock && (
                <div className="mt-4 grid sm:grid-cols-2 gap-3">
                  <div><label className="label !text-white" htmlFor="up-pass">Passphrase</label><input id="up-pass" type="password" autoComplete="new-password" className="field" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></div>
                  <div><label className="label !text-white" htmlFor="up-pass2">Type it again</label><input id="up-pass2" type="password" autoComplete="new-password" className="field" value={repeat} onChange={(e) => setRepeat(e.target.value)} /></div>
                  {lockProblem && <p className="sm:col-span-2 text-sm font-semibold text-signal">{lockProblem}</p>}
                </div>
              )}
            </div>
          </>
        )}
        {problem && <Problem>{problem}{fits > 0 && ' It is left out; the others still go.'}</Problem>}
        {queue.length > 0 && (
          <div className="sheet-actions sheet-end flex flex-wrap justify-end gap-3">
            <button type="button" className="btn btn-plain" onClick={() => setQueue([])}>Pick others</button>
            <button type="submit" className="btn btn-main" disabled={!best || Boolean(lockProblem) || fits === 0}><Upload className="h-5 w-5" />{queue.length === 1 ? 'Upload it' : `Upload ${queue.length} files`}</button>
          </div>
        )}
      </form>
    </Sheet>
  );
};
