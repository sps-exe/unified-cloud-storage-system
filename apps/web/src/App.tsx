import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { api, formatBytes, isOffline, SIGNED_OUT, type PublicConfig } from './lib/api';
import { extractFilesFromDataTransfer, type QueuedFile } from './lib/file-tree';
import { hullColor } from './lib/kinds';
import { SAMPLE_FILES } from './lib/sample-files';
import { useUploads } from './lib/use-uploads';
import { ToastProvider, useToast } from './components/Toast';
import { Navbar } from './components/Navbar';
import { Harbour, type Ship } from './components/Harbour';
import { StorageOverview } from './components/StorageOverview';
import { StoryStrip, type Story } from './components/StoryStrip';
import { UploadBar } from './components/UploadBar';
import { FileManager } from './components/FileManager';
import { AccountsModal } from './components/AccountsModal';
import { UploadModal } from './components/UploadModal';
import { AdminHealthModal } from './components/AdminHealthModal';
import { WebdavModal } from './components/WebdavModal';
import { AuthModal } from './components/AuthModal';
import { Landing } from './components/Landing';
import { Logo } from './components/Logo';
import { Plus, Upload } from './components/icons';
import type { FileDto, DriveAccountDetailDto, PaginationMeta } from '@ucss/shared';

interface Profile { email: string; isSample: boolean }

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

  const noticeFailure = useCallback((error: unknown) => { if (isOffline(error)) setConnectionLost(true); }, []);

  const fetchProfile = useCallback(async () => {
    try {
      const { data } = await api.request<Profile>('/api/auth/me');
      setProfile(data);
      setSession('in');
      setConnectionLost(false);
    } catch (error) {
      noticeFailure(error);
      // A rejected login clears the token; a network problem must not sign anyone out.
      setSession((was) => (!api.getToken() ? 'out' : was === 'in' ? 'in' : 'offline'));
    }
  }, [noticeFailure]);

  const fetchAccounts = useCallback(async () => {
    const { data } = await api.request<DriveAccountDetailDto[]>('/api/accounts');
    setAccounts(data);
    return data;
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
    void latest.current();
  }, [fetchProfile, fetchAccounts, noticeFailure]);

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
      setStory({ tone: 'good', what: `${params.get('email') ?? 'Your Google Drive'} joined the pool.`, why: 'Its free space now counts for every file you add. UCSS can only see files it puts there itself.', without: 'You would sign in to this account separately to use its space.' });
    } else if (connectError) {
      toast.error(connectError);
    }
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
    if (session === 'in') fetchAccounts().catch(noticeFailure);
  }, [session, fetchAccounts, noticeFailure]);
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
      await api.request('/api/auth/logout', { method: 'POST' });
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
  })), [accounts]);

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
  if (session === 'out' || !profile) {
    return (
      <>
        <Landing sampleMode={config?.sampleMode ?? false} registrationOpen={config?.registrationOpen ?? true} firstRun={config?.firstRun ?? false}
          starting={startingSample} onSample={startSample} onAuth={(register) => setAuth({ register })} />
        {auth && <AuthModal register={auth.register} registrationOpen={config?.registrationOpen ?? true} firstRun={config?.firstRun ?? false} onClose={() => setAuth(null)} onSuccess={() => { setAuth(null); window.scrollTo(0, 0); void fetchProfile(); }} />}
      </>
    );
  }

  const active = ships.filter((s) => s.active).length;
  const usable = ships.filter((s) => s.active).reduce((sum, s) => sum + s.usable, 0);

  return (
    <div className="min-h-dvh flex flex-col">
      <Navbar userEmail={profile.email} isSample={isSample} activeAccountsCount={active}
        onOpenAccounts={() => setDialog('accounts')} onOpenAdmin={() => setDialog('admin')} onOpenWebdav={() => setDialog('webdav')} onLogout={signOut} />
      {connectionLost && (
        <div role="alert" className="bg-crane-deep text-white px-4 sm:px-6 py-2 flex flex-wrap items-center gap-x-4 text-[15px] font-semibold">
          UCSS cannot be reached. You are looking at what was here before.<button className="underline underline-offset-4 min-h-[44px]" onClick={refreshAll}>Try again</button>
        </div>
      )}
      {isSample && (
        <div className="bg-white px-4 sm:px-6 py-1.5 flex flex-wrap items-center gap-x-4 text-[15px]">
          <p className="mr-auto py-1"><strong>Sample mode.</strong> The drives are pretend. Everything else is the real UCSS. It is thrown away when you leave.</p>
          {config?.registrationOpen && <button className="font-bold underline underline-offset-4 decoration-2 min-h-[44px]" onClick={signOut}>Leave and use my own drives</button>}
        </div>
      )}

      <main className="grow">
        <section aria-label="Your drives" className="bg-signal">
          <div className="px-4 sm:px-6 pt-5 flex flex-wrap items-end gap-x-8 gap-y-4">
            <div className="mr-auto">
              <h1 className="text-[clamp(44px,7vw,96px)] !leading-[0.9]">{accounts === null ? 'One moment' : active > 0 ? `Room for ${formatBytes(usable)}` : ships.length > 0 ? 'No drive connected' : 'No drive yet'}</h1>
              <p className="mt-2 text-[17px] font-medium">{active > 0 ? `on ${active} ${active === 1 ? 'drive' : 'drives'}, used as one. The biggest single file that fits now is ${formatBytes(Math.max(...ships.filter((s) => s.active).map((s) => s.usable)))}.` : ships.length > 0 ? 'Your files are still on their drives. Open Drives and press “Connect again”.' : 'Connect a Google Drive and its free space appears here.'}</p>
            </div>
            <div className="flex flex-wrap gap-3 pb-1">
              {active > 0 && <button className="btn btn-main" onClick={() => setUploadFiles([])}><Upload className="h-5 w-5" />Add files</button>}
              <button className={`btn ${active > 0 ? 'btn-plain' : 'btn-main'}`} onClick={() => setDialog('accounts')}><Plus className="h-5 w-5" />Add a drive</button>
            </div>
          </div>
          <div className="h-[300px] sm:h-[320px] mt-1">
            <Harbour ships={ships} job={uploads.job} selectedId={selectedAccount}
              onPickShip={(id) => { setSelectedAccount(id === selectedAccount ? '' : id); setPage(1); }}
              onSettled={(id) => { const told = uploads.storyOf(id); if (told) setStory(told); }} />
          </div>
          {isSample && (
            <div className="bg-sea-deep text-white px-4 sm:px-6 py-4 flex flex-wrap items-center gap-2.5">
              <span className="font-bold text-lg mr-2 w-full sm:w-auto">Send a made-up file</span>
              {SAMPLE_FILES.map((f) => (
                <button key={f.label} className="btn bg-white text-ink hover:bg-signal !px-4" onClick={async () => { const file = await f.make(); void uploads.start([{ file, relativePath: file.name }]); }}>
                  {f.label}, {f.size}{f.note && <span className="hidden md:inline font-normal">({f.note})</span>}
                </button>
              ))}
            </div>
          )}
        </section>
        <UploadBar state={uploads.state} onStop={uploads.stop} onRetry={uploads.retry} onDismiss={uploads.dismiss} />
        {story && <StoryStrip story={story} />}
        <StorageOverview ships={ships} />

        <FileManager files={files} meta={meta} accounts={accounts ?? []}
          search={search} onSearchChange={(val) => { setSearch(val); setPage(1); }}
          selectedAccount={selectedAccount} onAccountChange={(val) => { setSelectedAccount(val); setPage(1); }}
          selectedMime={selectedMime} onMimeChange={(val) => { setSelectedMime(val); setPage(1); }}
          sortBy={sortBy} sortOrder={sortOrder} onSortChange={(sb, so) => { setSortBy(sb); setSortOrder(so); setPage(1); }}
          page={page} onPageChange={setPage} onOpenUpload={() => setUploadFiles([])} onRefresh={refreshAll} tell={setStory} isLoading={isLoadingFiles} />
      </main>
      <footer className="bg-ink text-white px-4 sm:px-6 py-6 text-[15px]">Your files stay in your own Google Drives. UCSS keeps only the list.</footer>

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
