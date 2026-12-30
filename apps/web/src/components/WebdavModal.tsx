import React, { useState } from 'react';
import { Copy, Check } from './icons';
import { copyText } from '../lib/api';
import { Problem, Sheet } from './Sheet';

interface WebdavModalProps { onClose: () => void; userEmail: string; webdavUrl?: string; isSample: boolean }

export const WebdavModal: React.FC<WebdavModalProps> = ({ onClose, userEmail, webdavUrl: configured, isSample }) => {
  const url = configured || `${window.location.origin}/webdav`;
  const systems = {
    Windows: ['Open File Explorer, right-click This PC and choose Map network drive.', 'Paste the address into Folder.', 'Tick “Connect using different credentials” and press Finish.', `Sign in with ${userEmail} and your UCSS password.`],
    Mac: ['In Finder press Command + K.', 'Paste the address and press Connect.', `Choose Registered User, then sign in with ${userEmail} and your UCSS password.`],
    Linux: ['Install davfs2.', `Run: sudo mount -t davfs ${url} /mnt/ucss -o username=${userEmail}`, 'Type your UCSS password when asked.'],
  };
  const mine = /Mac/.test(navigator.userAgent) ? 'Mac' : /Linux|X11/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent) ? 'Linux' : 'Windows';
  const [system, setSystem] = useState<keyof typeof systems>(mine);
  const [copied, setCopied] = useState(false);
  const plainHttp = url.startsWith('http:');

  return (
    <Sheet title="Open as a folder on your computer" onClose={onClose} width={640} intro="All your drives show up as one normal folder. Copy a file into it and UCSS finds it a drive, exactly like here.">
      <div className="space-y-5">
        {isSample && <Problem>A sample has no password, so it cannot be opened as a folder. This works with a real account and its password.</Problem>}
        <div>
          <label className="label" htmlFor="dav-url">Address</label>
          <div className="flex gap-2">
            <input id="dav-url" readOnly value={url} className="field min-w-0" onFocus={(e) => e.target.select()} />
            <button className="btn btn-ink shrink-0" onClick={async () => { if (await copyText(url)) { setCopied(true); setTimeout(() => setCopied(false), 2500); } }}>{copied ? <Check className="h-5 w-5" /> : <Copy className="h-5 w-5" />}{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </div>
        <div>
          <div className="flex gap-1" role="group" aria-label="Your computer">
            {(Object.keys(systems) as Array<keyof typeof systems>).map((name) => (
              <button key={name} aria-pressed={system === name} onClick={() => setSystem(name)} className={`h-11 px-5 rounded-t-md font-bold text-[15px] ${system === name ? 'bg-ink text-white' : 'bg-quay hover:bg-signal'}`}>{name}</button>
            ))}
          </div>
          <ol className="bg-ink text-white rounded-b-lg rounded-tr-lg p-5 space-y-3">
            {systems[system].map((step, i) => (
              <li key={step} className="flex gap-3 text-[15px] leading-snug"><span className="display text-2xl text-signal w-6 shrink-0">{i + 1}</span><span className="[overflow-wrap:anywhere] pt-0.5">{step}</span></li>
            ))}
          </ol>
        </div>
        {system === 'Windows' && plainHttp && <p className="note">Windows only accepts a password over https. This address starts with http, so use a Mac or Linux computer, or put UCSS behind https first.</p>}
        <p className="note">The folder has no sub-folders. Saving a file with a name that exists replaces the old one.</p>
      </div>
    </Sheet>
  );
};
