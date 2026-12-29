import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from './icons';
import { api, formatBytes } from '../lib/api';
import { Problem, Sheet } from './Sheet';
import type { Story } from './StoryStrip';

interface AdminHealthModalProps {
  onClose: () => void;
  onReconciliationComplete: () => void;
  tell: (story: Story) => void;
  isSample: boolean;
}

interface SystemHealthData {
  completedFiles: number; pendingFiles: number; uploadingFiles: number; failedFiles: number; orphanedFiles: number; cancelledFiles: number;
  deletedFiles: number; potentiallyStuckFiles: number; completedWithoutDriveId: number; totalManagedBytes: string; activeAccountsCount: number;
  totalQuotaBytes: string; totalUsedBytes: string; totalReservedBytes: string;
}

interface ReconcileReport {
  stuckUploadsRecovered: Array<{ displayFilename: string; sizeBytes: string; googleEmail: string }>;
  reservationsCorrected: Array<{ googleEmail: string; previousReservedBytes: string; correctedReservedBytes: string }>;
  quotasSyncedCount: number;
}

export const AdminHealthModal: React.FC<AdminHealthModalProps> = ({ onClose, onReconciliationComplete, tell, isSample }) => {
  const [data, setData] = useState<SystemHealthData | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData((await api.request<SystemHealthData>('/api/admin/health')).data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The check-up could not start');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const attempt = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await action(); } catch (err) { setError(err instanceof Error ? err.message : 'That did not work'); }
    await load();
    onReconciliationComplete();
    setBusy(false);
  };

  const repair = () => attempt(async () => {
    const { data: r } = await api.request<ReconcileReport>('/api/admin/reconcile', {
      method: 'POST',
      // Real uploads get time to finish; a sample visitor should not have to wait 5 minutes to see the repair.
      body: JSON.stringify(isSample ? { uploadingThresholdMinutes: 1, pendingThresholdMinutes: 0 } : { uploadingThresholdMinutes: 10, pendingThresholdMinutes: 5 }),
    });
    const lines = [
      ...r.stuckUploadsRecovered.map((f) => `${f.displayFilename} never arrived. Gave back the ${formatBytes(f.sizeBytes)} held on ${f.googleEmail}.`),
      ...r.reservationsCorrected.map((a) => `${a.googleEmail} held ${formatBytes(a.previousReservedBytes)} by mistake. Now ${formatBytes(a.correctedReservedBytes)}.`),
      `Counted the space on ${r.quotasSyncedCount} ${r.quotasSyncedCount === 1 ? 'drive' : 'drives'} again.`,
    ];
    if (lines.length === 1) lines.unshift('Nothing was broken.');
    setReport(lines);
    tell({ tone: 'good', what: lines[0]!, why: 'UCSS compares its own notes with what is really happening on each drive. It also does this by itself every few minutes.', without: 'Each broken upload would block a little space forever, until the pool looks full while it is not.' });
  });
  const leaveHanging = () => attempt(async () => {
    setReport(null);
    await api.request('/api/files/allocate', { method: 'POST', body: JSON.stringify({ originalFilename: 'lost parcel.zip', fileSizeBytes: 4 * 1024 * 1024, mimeType: 'application/zip' }) });
    tell({ tone: 'plain', what: 'You started a 4 MB upload and walked away. Its space is now blocked.', why: 'UCSS holds space before a file travels, so two uploads can never fight over the same room.', without: 'Press “Check and repair” to see how the blocked space comes back.' });
  });

  const waiting = data ? data.pendingFiles + data.uploadingFiles : 0;
  const tiles = data && [
    { name: 'Safe', value: data.completedFiles, note: `${formatBytes(data.totalManagedBytes)} in all`, look: 'bg-go text-white' },
    { name: 'On the way', value: waiting, note: `${formatBytes(data.totalReservedBytes)} held`, look: waiting ? 'bg-signal' : 'bg-quay' },
    { name: 'Did not arrive', value: data.failedFiles + data.cancelledFiles, note: 'their space is free again', look: 'bg-quay' },
    { name: 'Deleted', value: data.deletedFiles, note: 'only the record is kept', look: 'bg-quay' },
  ];
  const trouble = data ? data.potentiallyStuckFiles + data.completedWithoutDriveId + data.orphanedFiles : 0;

  return (
    <Sheet title="Check-up" onClose={onClose} width={720} intro="Is every file where UCSS says it is, and is no space blocked by mistake?">
      <div className="space-y-5">
        {error && <Problem>{error}</Problem>}
        {tiles && (
          <>
            <dl className="grid grid-cols-2 sm:grid-cols-4 border-2 border-ink rounded-lg overflow-hidden">
              {tiles.map((t) => (
                <div key={t.name} className={`${t.look} p-3.5`}>
                  <dt className="text-sm font-bold">{t.name}</dt>
                  <dd><span className="display text-4xl tabular-nums">{t.value}</span><span className="block text-[13px] mt-1">{t.note}</span></dd>
                </div>
              ))}
            </dl>
            <p className="text-[15px] font-bold">
              {trouble > 0 ? `${trouble} ${trouble === 1 ? 'file needs' : 'files need'} attention. Run the repair.`
                : waiting > 0 ? 'Space is being held. That is normal while an upload runs.'
                : `All good on ${data.activeAccountsCount} connected ${data.activeAccountsCount === 1 ? 'drive' : 'drives'}.`}
            </p>
          </>
        )}
        {report && (
          <ul className="rounded-lg bg-go-pale border-2 border-go p-4 text-[15px] space-y-1.5" role="status">
            {report.map((line) => <li key={line} className="[overflow-wrap:anywhere]">{line}</li>)}
          </ul>
        )}
        <div className="sheet-actions flex flex-wrap gap-3">
          <button className="btn btn-main" onClick={repair} disabled={busy}><RefreshCw className={`h-5 w-5 ${busy ? 'animate-spin' : ''}`} />{busy ? 'Checking' : 'Check and repair'}</button>
          {isSample && <button className="btn btn-plain" onClick={leaveHanging} disabled={busy}>Leave an upload hanging</button>}
        </div>
        <p className="note max-w-[62ch]">The repair gives back space held by uploads that never finished, corrects the held-space count, and asks every drive how full it really is.</p>
      </div>
    </Sheet>
  );
};
