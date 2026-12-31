import React, { useState } from 'react';
import { RefreshCw, Plus } from './icons';
import { api, formatBytes, type PublicConfig } from '../lib/api';
import { hullColor } from '../lib/kinds';
import { Problem, Sheet } from './Sheet';
import type { Story } from './StoryStrip';
import type { DriveAccountDetailDto } from '@ucss/shared';

interface AccountsModalProps {
  onClose: () => void;
  accounts: DriveAccountDetailDto[];
  onRefresh: () => void;
  tell: (story: Story) => void;
  isSample: boolean;
  onCreateAccount: () => void;
  config: PublicConfig | null;
}

const STATUS: Record<string, string> = {
  ACTIVE: 'Connected',
  TOKEN_EXPIRED: 'Google stopped accepting it',
  DISCONNECTED: 'Disconnected by you',
  SUSPENDED: 'Paused',
  QUOTA_EXCEEDED: 'Full',
};

export const AccountsModal: React.FC<AccountsModalProps> = ({ onClose, accounts, onRefresh, tell, isSample, onCreateAccount, config }) => {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const [leaving, setLeaving] = useState<DriveAccountDetailDto | null>(null);

  const act = async (key: string, action: () => Promise<Story | void>) => {
    setBusy(key);
    setError(null);
    setDone('');
    try {
      const story = await action();
      if (story) { tell(story); setDone(story.what); } // said here too: the page behind cannot be seen
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work');
      onRefresh();
    } finally {
      setBusy('');
    }
  };

  const connect = (again?: DriveAccountDetailDto) => act('connect', async () => {
    if (isSample) {
      await api.request('/api/sample/drives', { method: 'POST' });
      return { tone: 'good', what: 'An empty pretend drive joined the pool.', why: 'Every drive you add gives all of its free space to the same pool. An empty one has the most room, so it gets the next files.', without: 'More space would mean one more account to open and search by hand.' };
    }
    sessionStorage.removeItem('ucss_pick_for'); // left over if a file window was abandoned
    const { data } = await api.request<{ url: string }>(`/api/oauth/google/connect${again ? `?email=${encodeURIComponent(again.googleEmail)}` : ''}`);
    window.location.href = data.url;
  });
  const sync = (a: DriveAccountDetailDto) => act(a.id, async () => {
    await api.request(`/api/accounts/${a.id}/sync`, { method: 'POST' });
    return { tone: 'good', what: `Counted the space on ${a.googleEmail} again.`, why: 'New emails and photos use the same space, so the number changes even when you do nothing here.', without: 'UCSS could send a file to a drive that is already full.' };
  });
  const reconnect = (a: DriveAccountDetailDto) => (isSample ? act(a.id, async () => {
    await api.request(`/api/sample/drives/${a.id}/plug`, { method: 'POST' });
    return { tone: 'good', what: `${a.googleEmail} is back in the pool.`, why: 'Its files never moved. UCSS only needed permission to reach them again.', without: 'Files on that drive would stay out of reach.' };
  }) : connect(a));
  const unplug = (a: DriveAccountDetailDto) => act(a.id, async () => {
    await api.request(`/api/sample/drives/${a.id}/unplug`, { method: 'POST' });
    return { tone: 'plain', what: `You broke ${a.googleEmail} on purpose. UCSS does not know yet.`, why: 'This is what happens when someone removes access in their Google settings: UCSS finds out the next time it uses the drive.', without: 'Send a file now and watch: UCSS notices, frees the held space and uses another drive next time.' };
  });
  const disconnect = (a: DriveAccountDetailDto) => act(a.id, async () => {
    await api.request(`/api/accounts/${a.id}`, { method: 'DELETE' });
    setLeaving(null);
    return { tone: 'plain', what: `${a.googleEmail} gets no new files.`, why: a.fileCount > 0 ? `Its ${a.fileCount} ${a.fileCount === 1 ? 'file stays' : 'files stay'} on Google Drive. ${isSample ? 'You can still open them here.' : 'Connect it again to open them here.'}` : 'It had no UCSS files, so nothing else changes.', without: 'UCSS would keep choosing this drive whenever it has the most room.' };
  });

  const needsSetup = !isSample && config !== null && !config.googleConfigured;
  const active = accounts.filter((a) => a.status === 'ACTIVE').length;

  return (
    <Sheet title="Your drives" onClose={onClose} width={860} intro={isSample
      ? 'These drives are pretend and small, so you can fill them quickly. Break one to see what UCSS does.'
      : 'Every Google account you connect adds its free space to one pool.'}>
      <div className="space-y-4">
        {error && <Problem>{error}</Problem>}
        {done && !error && <p role="status" className="note">{done}</p>}
        {needsSetup && (
          <div className="rounded-lg border-2 border-ink bg-sea-pale p-4 text-[15px] leading-relaxed">
            <h3 className="text-xl">One-time setup for the owner of this server</h3>
            <p className="mt-1">Google needs to know this server before anyone can connect a drive. It takes about five minutes.</p>
            <ol className="mt-2 list-decimal pl-5 space-y-1">
              <li>In the Google Cloud Console, turn on the Google Drive API and create an OAuth client of type “Web application”.</li>
              <li>Give it this redirect address: <code className="select-all bg-white px-1.5 py-0.5 rounded font-semibold [overflow-wrap:anywhere]">{config.googleRedirectUri}</code></li>
              <li>Put the client ID and secret into <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in the <code>.env</code> file, then restart.</li>
            </ol>
            <p className="mt-2">Every step is in <strong>docs/google-oauth-setup.md</strong>.</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn btn-main" onClick={() => connect()} disabled={busy !== '' || needsSetup}><Plus className="h-5 w-5" />{busy === 'connect' ? 'One moment' : isSample ? 'Add a pretend drive' : 'Connect a Google Drive'}</button>
          {isSample && config?.googleConfigured && <button className="btn btn-plain" onClick={onCreateAccount}>Use my real drives</button>}
          <button className="btn btn-quiet ml-auto" onClick={onRefresh}><RefreshCw className="h-4 w-4" />Refresh</button>
        </div>

        {accounts.length === 0 && <p className="note">No drive yet. Connect your first one and its free space shows up here.</p>}
        {accounts.length > 0 && active === 0 && <Problem>No drive is connected right now, so new files have nowhere to go.</Problem>}

        <ul className="space-y-3">
          {accounts.map((a, i) => {
            const limit = Number(a.quotaLimitBytes) || 1;
            const managed = Number(a.managedBytes);
            const on = a.status === 'ACTIVE';
            const bar = (bytes: number, look: string) => bytes > 0 && <div className="h-full border-r border-ink" style={{ width: `${Math.min(100, (bytes / limit) * 100)}%`, background: look }} />;
            return (
              <li key={a.id} className="rounded-lg border-2 border-ink overflow-hidden flex">
                <div className="w-4 shrink-0 border-r-2 border-ink" style={{ background: on ? hullColor(i) : '#8c98b5' }} />
                <div className="grow min-w-0 p-3.5 sm:p-4">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="text-xl break-all max-w-full" title={a.googleEmail}>{a.googleEmail}</h3>
                    <span className={`text-sm font-bold ${on ? 'text-go' : 'text-crane-deep'}`}>{STATUS[a.status] ?? a.status}</span>
                  </div>
                  <div className="mt-2.5 h-4 flex border-2 border-ink bg-[#ffe08a]" aria-hidden>
                    {bar(Number(a.quotaUsedBytes) - managed, '#b98a5e')}{bar(managed, on ? hullColor(i) : '#c3cde0')}
                    {bar(Number(a.reservedBytes), 'repeating-linear-gradient(135deg,#f0451e 0 4px,#fff 4px 8px)')}
                  </div>
                  <p className="mt-2 text-sm leading-relaxed">
                    {on && <><strong>Room for {formatBytes(a.usableBytes)}.</strong> </>}{formatBytes(a.quotaUsedBytes)} of {formatBytes(a.quotaLimitBytes)} used, {a.fileCount} {a.fileCount === 1 ? 'file' : 'files'} from UCSS.{' '}
                    {on && `${formatBytes(a.keptFreeBytes)} always stays empty so email keeps working.`}
                    {Number(a.reservedBytes) > 0 && ` ${formatBytes(a.reservedBytes)} held for uploads.`}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-4 -ml-2">
                    {!on && <button className="btn btn-ink ml-2 mr-1" disabled={busy !== '' || needsSetup} onClick={() => reconnect(a)}>Connect again</button>}
                    {on && <button className="btn btn-quiet" disabled={busy !== ''} onClick={() => sync(a)}>{busy === a.id ? 'Counting' : 'Count space again'}</button>}
                    {on && isSample && <button className="btn btn-quiet" disabled={busy !== ''} onClick={() => unplug(a)}>Break it on purpose</button>}
                    {on && <button className="btn btn-quiet" disabled={busy !== ''} onClick={() => setLeaving(a)}>Disconnect</button>}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {leaving && (
        <Sheet title={`Disconnect ${leaving.googleEmail}?`} onClose={() => setLeaving(null)} width={460} tone="bg-crane-pale">
          <p className="text-[15px] leading-relaxed">{isSample ? 'It gets no new files. Files already on it stay there, and you can still open them here.' : 'UCSS cancels its access with Google and erases the key. Files stay in that Drive, but you cannot open them here until you connect it again.'} You can connect it again at any time.</p>
          {error && <div className="mt-3"><Problem>{error}</Problem></div>}
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <button className="btn btn-plain" onClick={() => setLeaving(null)}>Keep it</button>
            <button className="btn btn-main" disabled={busy !== ''} onClick={() => disconnect(leaving)}>Disconnect</button>
          </div>
        </Sheet>
      )}
    </Sheet>
  );
};
