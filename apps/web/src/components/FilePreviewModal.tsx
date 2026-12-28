// =============================================================================
// UCSS Web — Preview: video and audio with seeking, images, PDF, text and code,
// and locked files, which are opened in this browser only.
// =============================================================================

import React, { useEffect, useState } from 'react';
import { Download, Key, Copy, Check, RefreshCw } from './icons';
import { api, copyText, formatBytes } from '../lib/api';
import { kindOf } from '../lib/kinds';
import { useToast } from './Toast';
import { Problem, Sheet } from './Sheet';
import { decryptFileClientSide } from '../lib/zk-crypto';
import type { FileDto } from '@ucss/shared';

const TEXT_PREVIEW_BYTES = 1024 * 1024;
const TEXT_NAMES = /\.(txt|md|json|js|ts|tsx|jsx|py|html|css|yaml|yml|sql|sh|env|csv|log|xml)$/i;

const MIME_BY_NAME: Array<[RegExp, string]> = [
  [/\.svg$/i, 'image/svg+xml'], [/\.jpe?g$/i, 'image/jpeg'], [/\.(png|gif|webp)$/i, 'image/png'], [/\.(mp4|webm|mov)$/i, 'video/mp4'],
  [/\.wav$/i, 'audio/wav'], [/\.(mp3|ogg|m4a)$/i, 'audio/mpeg'], [/\.pdf$/i, 'application/pdf'], [TEXT_NAMES, 'text/plain'],
];

type View = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'none';
function viewOf(name: string, mime: string): View {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  // "/xml" but not Office files, whose types contain "openxmlformats"
  if (mime.startsWith('text/') || /json|javascript|typescript|[/+]xml$/.test(mime) || TEXT_NAMES.test(name)) return 'text';
  return 'none';
}

export const FilePreviewModal: React.FC<{ file: FileDto; onClose: () => void; /** A drive refused: the page should look at its drives again. */ onTrouble: () => void }> = ({ file, onClose, onTrouble }) => {
  const toast = useToast();
  const locked = file.displayFilename.endsWith('.enc');
  const [opened, setOpened] = useState<{ url: string; name: string; mime: string } | null>(null);
  const [streamUrl, setStreamUrl] = useState<string>();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');

  const name = opened?.name ?? file.displayFilename;
  const mime = opened?.mime ?? file.mimeType;
  const view: View = locked && !opened ? 'none' : viewOf(name, mime);
  const url = opened?.url ?? streamUrl;
  const cut = !locked && view === 'text' && Number(file.sizeBytes) > TEXT_PREVIEW_BYTES;

  useEffect(() => {
    if (locked || view === 'none') return;
    let current = true;
    api.fileUrl(file.id, 'stream').then((u) => current && setStreamUrl(u)).catch((err) => current && setError(err.message));
    return () => { current = false; };
  }, [file.id, locked, view]);

  useEffect(() => {
    if (view !== 'text' || !url || opened) return; // unlocked text is already here
    let current = true;
    fetch(url, cut ? { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` } } : undefined)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? `The drive did not answer (${res.status}).`);
        return res.text();
      })
      .then((t) => current && setText(t))
      .catch((err) => { if (!current) return; setError(err.message); onTrouble(); });
    return () => { current = false; };
  }, [view, url, cut, opened]);

  useEffect(() => () => { if (opened) URL.revokeObjectURL(opened.url); }, [opened]);

  // Media elements only say "it failed"; ask the server for the reason.
  const explain = () => {
    if (!url || opened) return setError('This browser cannot show this file. Download it to open it with another program.');
    fetch(url, { headers: { Range: 'bytes=0-0' } })
      .then(async (res) => { setError(res.ok ? 'This browser cannot show this file. Download it to open it with another program.' : (await res.json()).error.message); if (!res.ok) onTrouble(); })
      .catch(() => setError('The drive did not answer. Try again in a moment.'));
  };

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(await api.fileUrl(file.id, 'download'));
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? 'The locked file could not be fetched.');
      const bytes = await decryptFileClientSide(await res.arrayBuffer(), passphrase.trim());
      const plain = file.displayFilename.replace(/\.enc$/, '');
      const type = MIME_BY_NAME.find(([re]) => re.test(plain))?.[1] ?? 'application/octet-stream';
      if (viewOf(plain, type) === 'text') setText(new TextDecoder().decode(bytes));
      setOpened({ url: URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type })), name: plain, mime: type });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'It could not be unlocked');
    } finally {
      setBusy(false);
    }
  };
  const copy = async (what: string) => { if (await copyText(what)) { setCopied(what); setTimeout(() => setCopied(''), 2000); } };

  const kind = kindOf(name, mime);
  return (
    <Sheet title={name} onClose={onClose} width={980} intro={<>{formatBytes(file.sizeBytes)} on {file.driveAccountEmail}. {opened ? 'Unlocked in this browser only.' : 'It comes straight from that drive.'}</>}>
      <div className="flex flex-col items-center justify-center gap-4 min-h-[260px]">
        {error && <Problem>{error}</Problem>}

        {locked && !opened && (
          <form onSubmit={unlock} className="w-full max-w-md space-y-4 bg-ink text-white rounded-lg p-5 sm:p-6">
            <div>
              <h3 className="text-2xl">This file is locked</h3>
              <p className="mt-1.5 text-[15px] leading-snug">Your browser scrambled it before the upload. Type the passphrase to open it here. The passphrase is not sent anywhere.</p>
            </div>
            <div><label className="label !text-white" htmlFor="unlock">Passphrase</label><input id="unlock" type="password" data-autofocus autoComplete="off" className="field" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></div>
            <button type="submit" className="btn bg-signal text-ink hover:bg-white w-full" disabled={busy || !passphrase.trim()}>{busy ? <RefreshCw className="h-5 w-5 animate-spin" /> : <Key className="h-5 w-5" />}{busy ? 'Unlocking' : 'Unlock'}</button>
          </form>
        )}

        {!error && url && view === 'video' && <video src={url} controls playsInline onError={explain} className="max-h-[62vh] max-w-full bg-black rounded" />}
        {!error && url && view === 'image' && <img src={url} alt={name} onError={explain} className="max-h-[62vh] max-w-full object-contain rounded" />}
        {!error && url && view === 'pdf' && <iframe src={url} title={name} className="w-full h-[62vh] rounded border-2 border-ink bg-white" />}
        {!error && url && view === 'audio' && (
          <div className="w-full max-w-lg text-center">
            <span className="h-24 w-36 mx-auto grid place-items-center border-2 border-ink rounded" style={{ backgroundColor: kind.color, backgroundImage: 'repeating-linear-gradient(90deg,rgb(16 27 58/.16) 0 3px,transparent 3px 16px)' }}><kind.Icon className="h-10 w-10" /></span>
            <audio src={url} controls onError={explain} className="w-full mt-5" />
          </div>
        )}
        {!error && view === 'text' && (
          <div className="w-full">
            <div className="flex items-center justify-between gap-3 min-h-[44px]">
              <span className="note">{text === null ? 'Opening' : cut ? 'This is the first 1 MB. Download the file to see all of it.' : `${text.split('\n').length} ${text.includes('\n') ? 'lines' : 'line'}`}</span>
              {text && <button className="btn btn-quiet" onClick={() => copy(text)}>{copied === text ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}{copied === text ? 'Copied' : 'Copy text'}</button>}
            </div>
            {text !== null && <pre tabIndex={0} className="max-h-[56vh] overflow-auto bg-quay rounded p-4 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{text || 'This file is empty.'}</pre>}
          </div>
        )}
        {view === 'none' && (!locked || opened) && (
          <div className="text-center">
            <span className="h-24 w-36 mx-auto grid place-items-center border-2 border-ink rounded" style={{ color: kind.text, backgroundColor: kind.color, backgroundImage: 'repeating-linear-gradient(90deg,rgb(16 27 58/.16) 0 3px,transparent 3px 16px)' }}><kind.Icon className="h-10 w-10" /></span>
            <p className="mt-4 text-[15px]">There is no preview for this kind of file. Download it to open it.</p>
          </div>
        )}
        {!error && !url && !locked && view !== 'none' && view !== 'text' && <p className="note">Opening</p>}
      </div>

      <div className="mt-5 sheet-actions sheet-end flex flex-wrap items-center gap-3">
        {file.checksumSha256 && (
          <button className="btn btn-quiet !whitespace-normal text-left mr-auto text-sm" onClick={() => copy(file.checksumSha256!)} title={`SHA-256: ${file.checksumSha256}`}>
            {copied === file.checksumSha256 ? <Check className="h-4 w-4 shrink-0" /> : <Copy className="h-4 w-4 shrink-0" />}{copied === file.checksumSha256 ? 'Fingerprint copied' : 'Copy fingerprint (SHA-256)'}
          </button>
        )}
        {opened && <a className="btn btn-main" href={opened.url} download={opened.name.split('/').pop()}><Download className="h-5 w-5" />Save unlocked file</a>}
        <button className={`btn ${opened ? 'btn-plain' : 'btn-main'}`} onClick={() => api.download(file.id).catch((err) => { toast.error(`Download failed. ${err.message}`); onTrouble(); })}><Download className="h-5 w-5" />{locked ? 'Download locked file' : 'Download'}</button>
      </div>
    </Sheet>
  );
};
