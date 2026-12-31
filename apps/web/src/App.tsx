import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { api, formatBytes, isOffline, RequestError, SIGNED_OUT, type PublicConfig } from './lib/api';
import { extractFilesFromDataTransfer, type QueuedFile } from './lib/file-tree';
import { hullColor, kindOf } from './lib/kinds';
import { SAMPLE_FILES } from './lib/sample-files';
import { useUploads } from './lib/use-uploads';
import { ToastProvider, useToast } from './components/Toast';
import { Navbar } from './components/Navbar';
import { Harbour, type Ship } from './components/Harbour';
import { StorageOverview } from './components/StorageOverview';
import { SiteLinks } from './components/SiteLinks';
import { StoryStrip, type Story } from './components/StoryStrip';
import { UploadBar } from './components/UploadBar';
import { FileManager } from './components/FileManager';
import { AccountsModal } from './components/AccountsModal';
import { UploadModal } from './components/UploadModal';
import { AdminHealthModal } from './components/AdminHealthModal';
import { WebdavModal } from './components/WebdavModal';
import { DriveFiles } from './components/DriveFiles';
import { AuthModal } from './components/AuthModal';
import { Landing } from './components/Landing';
import { Logo } from './components/Logo';
import { Plus, Upload } from './components/icons';
import type { FileDto, DriveAccountDetailDto, PaginationMeta } from '@ucss/shared';

interface Profile { email: string; isSample: boolean }

/** The server sends codes, never text, so a crafted link cannot put its own words on the page. */
const CONNECT_ERRORS: Record<string, string> = {
  cancelled: 'The Google connection was cancelled.',
  expired: 'That Google connection ran out of time or was started in another browser. Press Connect again, here.',
  failed: 'Google did not finish the connection. Try again.',
  scope: 'Drive access was not ticked on Google’s screen. Connect again and tick the Drive box.',
};

function DashboardApp() {
  const toast = useToast();
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [configReady, setConfigReady] = useState(false); // the front page's main button depends on it and must not change under a click
  const [session, setSession] = useState<'loading' | 'in' | 'out' | 'offline'>('loading');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [accounts, setAccounts] = useState<DriveAccountDetailDto[] | null>(null);
  const [files, setFiles] = useState<FileDto[]>([]);
  const [isLoadingFiles, setIsLoadingFiles] = useState(true);
  const [meta, setMeta] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [connectionLost, setConnectionLost] = useState(false);

  const [search, setSearch] = useState('');
  const [selectedAccount, setSelectedAccount] = useState('');
  const [selectedMime, setSelectedMime] = useState('');
  const [sortBy, setSortBy] = useState('createdAt');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);

  const [dialog, setDialog] = useState<'accounts' | 'admin' | 'webdav' | null>(null);
  const [auth, setAuth] = useState<{ register: boolean } | null>(null);
  const [startingSample, setStartingSample] = useState(false);
  const [uploadFiles, setUploadFiles] = useState<QueuedFile[] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [story, setStory] = useState<Story | null>(null);
  const [cargo, setCargo] = useState<Record<string, Array<{ color: string; bytes: number }>>>({});
  const [names, setNames] = useState<string[]>([]); // for the folder buttons
  const [settled, setSettled] = useState(0); // the last upload the crane has finished showing
  const connected = useRef<string | null>(null);

  const noticeFailure = useCallback((error: unknown) => { if (isOffline(error)) setConnectionLost(true); }, []);

  const fetchProfile = useCallback(async () => {
    try {
      const { data } = await api.request<Profile>('/api/auth/me');
      setProfile(data);
      setSession('in');
      setConnectionLost(false);
    } catch (error) {
      noticeFailure(error);
      // A rejected login clears the token; a network or server problem must not sign anyone out.
      const down = error instanceof RequestError && (error.status === 0 || error.status >= 500);
      setSession((was) => (!api.getToken() ? 'out' : was === 'in' ? 'in' : down ? 'offline' : 'out'));
    }
  }, [noticeFailure]);

  const fetchAccounts = useCallback(async () => {
    const { data } = await api.request<DriveAccountDetailDto[]>('/api/accounts');
    setAccounts(data);
    return data;
  }, []);

  // The newest hundred files give the containers on the ships their colours.
  const fetchCargo = useCallback(async () => {
    const { data } = await api.request<FileDto[]>('/api/files?pageSize=100&sortBy=createdAt&sortOrder=desc');
    const next: Record<string, Array<{ color: string; bytes: number }>> = {};
    for (const f of data) (next[f.driveAccountId] ??= []).unshift({ color: kindOf(f.displayFilename, f.mimeType).color, bytes: Number(f.sizeBytes) });
    setCargo(next);
    setNames(data.map((f) => f.displayFilename));
  }, []);

  const latestFetch = useRef(0);
  const fetchFiles = useCallback(async () => {
    const mine = ++latestFetch.current; // while typing, a slow old answer must not replace a newer one
    setIsLoadingFiles(true);
    try {
      const params = new URLSearchParams({ page: page.toString(), pageSize: '20', sortBy, sortOrder });
      if (search.trim()) params.append('search', search.trim());
      if (selectedAccount) params.append('driveAccountId', selectedAccount);
      if (selectedMime) params.append('mimeType', selectedMime);
      const res = await api.request<FileDto[]>(`/api/files?${params.toString()}`);
      if (mine !== latestFetch.current) return;
      if (res.data.length === 0 && page > 1) {
        setPage(page - 1); // the last file on this page was deleted
        return;
      }
      setFiles(res.data);
      if (res.meta) setMeta(res.meta);
    } catch (error) {
      noticeFailure(error); // the list already on screen stays
    } finally {
      if (mine === latestFetch.current) setIsLoadingFiles(false);
    }
  }, [page, search, selectedAccount, selectedMime, sortBy, sortOrder, noticeFailure]);

  const latest = useRef(fetchFiles);
  latest.current = fetchFiles;
  const refreshAll = useCallback(() => {
    void fetchProfile();
    fetchAccounts().catch(noticeFailure);
    fetchCargo().catch(noticeFailure);
    void latest.current();
  }, [fetchProfile, fetchAccounts, fetchCargo, noticeFailure]);

  const loadStart = useCallback(() => {
    if (api.getToken() || api.getRefreshToken()) void fetchProfile();
    else setSession('out');
    api.request<PublicConfig>('/api/config').then((r) => setConfig(r.data)).catch(() => undefined).finally(() => setConfigReady(true));
  }, [fetchProfile]);

  useEffect(() => {
    loadStart();
    const params = new URLSearchParams(window.location.search);
    const connectError = params.get('connect_error');
    if (params.get('connected') === 'true') {
      connected.current = params.get('email');
    } else if (connectError) {
      toast.error(CONNECT_ERRORS[connectError] ?? CONNECT_ERRORS.failed!);
    }
    if (connectError) sessionStorage.removeItem('ucss_pick_for');
    if (params.has('connected') || connectError) window.history.replaceState({}, '', window.location.pathname);

    const signedOut = () => { setSession('out'); toast.info('You were signed out. Sign in again to go on.'); };
    // Another tab signed out or changed user: start clean instead of mixing two people's files.
    const otherTab = (e: StorageEvent) => { if (e.key === 'ucss_refresh_token') window.location.reload(); };
    const online = () => refreshAll();
    window.addEventListener(SIGNED_OUT, signedOut);
    window.addEventListener('storage', otherTab);
    window.addEventListener('online', online);
    return () => { window.removeEventListener(SIGNED_OUT, signedOut); window.removeEventListener('storage', otherTab); window.removeEventListener('online', online); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (session !== 'in') return;
    fetchAccounts().catch(noticeFailure);
    fetchCargo().catch(noticeFailure);
  }, [session, fetchAccounts, fetchCargo, noticeFailure]);
  // Only a drive that really is in the pool is announced; the address alone proves nothing.
  useEffect(() => {
    const drive = accounts?.find((a) => a.googleEmail === connected.current);
    if (!drive) return;
    const wanted = sessionStorage.getItem('ucss_pick_for');
    sessionStorage.removeItem('ucss_pick_for');
    if (wanted === drive.googleEmail) {
      toast.success(`The files you picked from ${wanted} are under “Already in your drives”.`);
      connected.current = null;
      return;
    }
    // Choosing another Google account must not look like success.
    if (wanted) toast.error(`You signed in with another account, so ${wanted} is unchanged. Press “Pick old files” and choose ${wanted}.`);
    setStory({ tone: 'good', what: `${connected.current} joined the pool.`, why: 'Its free space now counts for every file you add. To see what was already in it, look under “Already in your drives”.', without: 'You would sign in to this account separately to use its space.' });
    connected.current = null;
  }, [accounts]);
  useEffect(() => {
    if (session === 'in') void fetchFiles();
  }, [session, fetchFiles]);

  const isSample = profile?.isSample ?? false;
  const maxUploadBytes = isSample ? Math.min(25 * 1024 ** 2, config?.maxUploadBytes ?? Infinity) : config?.maxUploadBytes;
  const uploads = useUploads({ getAccounts: fetchAccounts, onChange: refreshAll, tell: setStory, maxUploadBytes });

  // Leaving the page would cut the running upload.
  useEffect(() => {
    if (!uploads.state.running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploads.state.running]);

  // Files can be dropped anywhere on the page.
  useEffect(() => {
    if (session !== 'in') return;
    const isFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') && !document.querySelector('dialog[open]');
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); if (isFiles(e)) setDragging(true); };
    const leave = (e: DragEvent) => { if (!e.relatedTarget) setDragging(false); };
    const drop = async (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      setDragging(false);
      if (!isFiles(e)) return;
      const dropped = await extractFilesFromDataTransfer(e.dataTransfer);
      if (dropped.length > 0) setUploadFiles(dropped);
      else toast.info('That folder is empty, so there is nothing to upload.');
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('dragleave', leave); window.removeEventListener('drop', drop); };
  }, [session, toast]);

  const signOut = async () => {
    try {
      if (isSample) await api.request('/api/sample', { method: 'DELETE' });
      await api.request('/api/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken: api.getRefreshToken() }) });
    } catch {
      // The tokens below are removed either way.
    }
    api.setToken(null);
    api.setRefreshToken(null);
    window.location.replace('/'); // a fresh page, so the next person sees nothing of this one
  };
  const startSample = async () => {
    setStartingSample(true);
    try {
      const { data } = await api.request<{ accessToken: string; refreshToken: string }>('/api/sample', { method: 'POST' });
      api.setToken(data.accessToken);
      api.setRefreshToken(data.refreshToken);
      window.scrollTo(0, 0);
      await fetchProfile();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The sample could not start');
    } finally {
      setStartingSample(false);
    }
  };

  const ships = useMemo<Ship[]>(() => (accounts ?? []).map((a, i) => ({
    id: a.id,
    name: a.googleEmail,
    color: hullColor(i),
    limit: Number(a.quotaLimitBytes) || 1,
    other: Math.max(0, Number(a.quotaUsedBytes) - Number(a.managedBytes)),
    managed: Number(a.managedBytes),
    held: Number(a.reservedBytes),
    kept: Number(a.keptFreeBytes),
    usable: Number(a.usableBytes),
    active: a.status === 'ACTIVE',
    cargo: cargo[a.id],
  })), [accounts, cargo]);

  if (session === 'loading' || (session === 'out' && !configReady)) {
    return <div className="min-h-dvh bg-signal grid place-items-center" role="status" aria-label="Opening UCSS"><Logo className="h-20 w-20 animate-pulse" /></div>;
  }
  if (session === 'offline') {
    return (
      <div className="min-h-dvh bg-signal grid place-items-center px-6 text-center">
        <div><Logo className="h-20 w-20 mx-auto" /><h1 className="text-5xl mt-6">UCSS cannot be reached</h1><p className="mt-3 text-lg max-w-[44ch] mx-auto">You are still signed in and your files are safe on your drives. Check your internet connection.</p><button className="btn btn-main mt-6" onClick={loadStart}>Try again</button></div>
      </div>
    );
  }
  // A public demo without Google keys cannot connect real drives, so it offers no sign-up.
  const canRegister = (config?.registrationOpen ?? true) && !(config?.sampleMode && !config.googleConfigured);

  if (session === 'out' || !profile) {
    return (
      <>
        <Landing sampleMode={config?.sampleMode ?? false} registrationOpen={canRegister} firstRun={config?.firstRun ?? false}
          starting={startingSample} onSample={startSample} onAuth={(register) => setAuth({ register })} />
        {auth && <AuthModal register={auth.register} registrationOpen={canRegister} firstRun={config?.firstRun ?? false} onClose={() => setAuth(null)} onSuccess={() => { setAuth(null); window.scrollTo(0, 0); void fetchProfile(); }} />}
      </>
    );
  }

  const openDrives = () => { setDialog('accounts'); fetchAccounts().catch(noticeFailure); };
  const noDrive = accounts !== null && ships.length === 0;
  // "1 file saved" waits for the crane, so the words never run ahead of the picture.
  const carrying = !uploads.state.running && uploads.state.failures.length === 0 && uploads.job?.stage === 'done' && settled < uploads.job.id;
  const active = ships.filter((s) => s.active).length;
  const usable = ships.filter((s) => s.active).reduce((sum, s) => sum + s.usable, 0);

  return (
    <div className="min-h-dvh flex flex-col">
      <span className="hookline" aria-hidden />
      <Navbar userEmail={profile.email} isSample={isSample} activeAccountsCount={active}
        onOpenAccounts={openDrives} onOpenAdmin={() => setDialog('admin')} onOpenWebdav={() => setDialog('webdav')} onOpenAllFiles={() => { const list = document.getElementById('all-files'); if (list) list.scrollIntoView({ behavior: 'smooth' }); else openDrives(); }} onLogout={signOut} />
      {connectionLost && (
        <div role="alert" className="bg-crane-deep text-white px-4 sm:px-6 py-2 flex flex-wrap items-center gap-x-4 text-[15px] font-semibold">
          UCSS cannot be reached. You are looking at what was here before.<button className="underline underline-offset-4 min-h-[44px]" onClick={refreshAll}>Try again</button>
        </div>
      )}
      {isSample && (
        <div className="bg-white px-4 sm:px-6 py-1 flex flex-wrap items-center justify-between gap-x-4 text-[15px]">
          <p className="py-1"><strong>Sample mode.</strong><span className="hidden sm:inline"> Pretend drives, real UCSS.</span><span className="hidden md:inline"> It is thrown away when you leave.</span></p>
          {canRegister && <button className="font-bold underline underline-offset-4 decoration-2 min-h-[44px]" onClick={signOut}>Use my own drives</button>}
        </div>
      )}

      <main className="grow">
        <section aria-label="Your drives" className="bg-signal">
          <div className="px-4 sm:px-6 pt-3 sm:pt-5 flex flex-wrap items-end gap-x-8 gap-y-3">
            <div className="mr-auto">
              <h1 className="text-[clamp(40px,6.4vw,88px)] !leading-[0.9]">{accounts === null ? 'One moment' : active > 0 ? `Room for ${formatBytes(usable)}` : ships.length > 0 ? 'No drive connected' : 'No drive yet'}</h1>
              <p className="mt-1.5 text-[15px] sm:text-[17px] font-medium leading-snug">{active > 0 ? `on ${active} ${active === 1 ? 'drive' : 'drives'}. Biggest single file that fits: ${formatBytes(Math.max(...ships.filter((s) => s.active).map((s) => s.usable)))}.` : ships.length > 0 ? 'Your files are still on their drives. Open Drives and press “Connect again”.' : 'Connect a Google Drive and it sails in here as a ship.'}</p>
            </div>
            <div className="flex flex-wrap gap-2 sm:gap-3 pb-1">
              {active > 0 && <button className="btn btn-main" onClick={() => setUploadFiles([])}><Upload className="h-5 w-5" />Add files</button>}
              <button className={`btn ${active > 0 ? 'btn-plain' : 'btn-main'}`} onClick={openDrives}><Plus className="h-5 w-5" />Add a drive</button>
            </div>
          </div>
          {isSample && active > 0 && (
            <div className="px-4 sm:px-6 pt-3 grid grid-cols-2 lg:flex lg:flex-wrap items-center gap-2" role="group" aria-label="Send a made-up file">
              <span className="col-span-2 font-extrabold text-[17px] lg:mr-1">Send a made-up file</span>
              {SAMPLE_FILES.map((f) => {
                const kind = kindOf(f.name);
                return (
                  <button key={f.label} className="btn border-2 border-ink !px-2 sm:!px-4 !justify-start sm:!justify-center hover:brightness-110 !whitespace-normal text-left leading-tight" style={{ background: kind.color, color: kind.text }}
                    onClick={async () => { const file = await f.make(); void uploads.start([{ file, relativePath: file.name }]); }}>
                    <kind.Icon className="h-5 w-5 shrink-0" /><span>{f.label}, {f.size}{f.note && <span className="hidden xl:inline font-medium"> ({f.note})</span>}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="h-[390px] sm:h-[480px] mt-2">
            <Harbour ships={ships} job={uploads.job} selectedId={selectedAccount} onAdd={noDrive ? openDrives : undefined}
              onPickShip={(id) => { setSelectedAccount(id === selectedAccount ? '' : id); setPage(1); }}
              onSettled={(id) => { setSettled(id); const told = uploads.storyOf(id); if (told) setStory(told); }} />
          </div>
        </section>
        {!carrying && <UploadBar state={uploads.state} onStop={uploads.stop} onRetry={uploads.retry} onDismiss={uploads.dismiss} />}
        {story && <StoryStrip story={story} />}
        {ships.length > 0 && <StorageOverview ships={ships} />}

        <FileManager allNames={names} onDeleted={uploads.forget} files={files} meta={meta} accounts={accounts ?? []}
          search={search} onSearchChange={(val) => { setSearch(val); setPage(1); }}
          selectedAccount={selectedAccount} onAccountChange={(val) => { setSelectedAccount(val); setPage(1); }}
          selectedMime={selectedMime} onMimeChange={(val) => { setSelectedMime(val); setPage(1); }}
          sortBy={sortBy} sortOrder={sortOrder} onSortChange={(sb, so) => { setSortBy(sb); setSortOrder(so); setPage(1); }}
          page={page} onPageChange={setPage} onOpenUpload={() => setUploadFiles([])} onRefresh={refreshAll} tell={setStory} isLoading={isLoadingFiles} />
        {active > 0 && <DriveFiles drives={accounts!.filter((a) => a.status === 'ACTIVE').map((a) => `${a.id}:${a.fullAccess}:${a.fileCount}`).join()} isSample={isSample} onChanged={() => { setStory(null); refreshAll(); }} />}
      </main>
      <footer className="bg-ink text-white px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-3 text-[15px]"><span>Your files stay in your own Google Drives. UCSS keeps only the list.</span><SiteLinks /></footer>

      {dragging && (
        <div className="fixed inset-0 z-40 bg-signal grid place-items-center text-center px-6 pointer-events-none">
          <div><Logo className="h-24 w-24 mx-auto" /><p className="display text-6xl mt-6">Let go to add</p><p className="mt-3 text-xl">Each file goes to the drive with the most room.</p></div>
        </div>
      )}
      {uploadFiles && <UploadModal accounts={accounts ?? []} initialFiles={uploadFiles} maxUploadBytes={maxUploadBytes} onClose={() => setUploadFiles(null)} onStart={(items) => { window.scrollTo({ top: 0, behavior: 'smooth' }); void uploads.start(items); }} />}
      {dialog === 'accounts' && <AccountsModal accounts={accounts ?? []} config={config} isSample={isSample} tell={setStory} onClose={() => setDialog(null)} onRefresh={refreshAll} onCreateAccount={signOut} />}
      {dialog === 'admin' && <AdminHealthModal isSample={isSample} tell={setStory} onClose={() => setDialog(null)} onReconciliationComplete={refreshAll} />}
      {dialog === 'webdav' && <WebdavModal isSample={isSample} onClose={() => setDialog(null)} userEmail={isSample ? 'your email' : profile.email} webdavUrl={config?.webdavUrl} />}
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <DashboardApp />
    </ToastProvider>
  );
}
