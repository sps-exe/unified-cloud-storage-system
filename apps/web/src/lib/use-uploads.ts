// =============================================================================
// Uploads live here, outside any dialog, so the page stays usable while they run.
// Each file: ask the server to choose a drive and hold the space, then send it.
// =============================================================================

import { useCallback, useRef, useState } from 'react';
import type { DriveAccountDetailDto, FileDto } from '@ucss/shared';
import { api, formatBytes, RequestError, uploadWithProgress } from './api';
import { encryptFileClientSide } from './zk-crypto';
import type { QueuedFile } from './file-tree';
import type { Job } from '../components/Harbour';
import type { Story } from '../components/StoryStrip';
import { kindOf } from './kinds';

export interface UploadItem extends QueuedFile {
  displayName?: string;
  /** One drive picked by hand; leave out to let UCSS choose. */
  driveId?: string;
  passphrase?: string;
}
interface Failure { item: UploadItem; message: string }
export interface UploadState {
  running: boolean;
  total: number;
  finished: number;
  name: string;
  driveName?: string;
  /** 0 to 1 while the file travels to UCSS; 1 while UCSS hands it to the drive. */
  fraction: number;
  failures: Failure[];
  /** How many of them are left over from an earlier batch. */
  earlier: number;
}
const IDLE: UploadState = { running: false, total: 0, finished: 0, name: '', fraction: 0, failures: [], earlier: 0 };

const short = (email: string) => email.split('@')[0]!;
export const driveNames = (list: string[]) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

export function useUploads({ getAccounts, onChange, tell, maxUploadBytes }: {
  getAccounts: () => Promise<DriveAccountDetailDto[]>;
  onChange: () => void;
  tell: (story: Story) => void;
  maxUploadBytes?: number;
}) {
  const [state, setState] = useState<UploadState>(IDLE);
  const [job, setJob] = useState<Job | null>(null);
  const stories = useRef(new Map<number, Story>());
  const queue = useRef<UploadItem[]>([]);
  const running = useRef(false);
  const unsaved = useRef<Failure[]>([]); // kept until retried or hidden, so a later upload cannot wipe the notice
  const skipped = useRef<UploadItem[]>([]); // queued when Stop was pressed
  const abort = useRef(new AbortController());
  const nextJob = useRef(1);
  const justAsked = useRef(false); // only the first file of a batch may move the page
  const patch = (p: Partial<UploadState>) => setState((s) => ({ ...s, ...p }));

  const sendOne = async (item: UploadItem): Promise<{ story: Story }> => {
    const id = nextJob.current++;
    const plainName = item.displayName?.trim() || item.relativePath;
    const name = item.passphrase && !plainName.endsWith('.enc') ? `${plainName}.enc` : plainName;
    patch({ name, fraction: 0, driveName: undefined });
    const kind = kindOf(name, item.file.type || undefined);
    let current: Job = { id, name: name.split('/').pop()!, label: kind.label.replace(' file', ''), color: kind.color, text: kind.text, picked: Boolean(item.driveId), stage: 'moving', tapped: justAsked.current };
    justAsked.current = false;
    setJob(current);
    const update = (p: Partial<Job>) => { current = { ...current, ...p }; setJob(current); };

    let heldFor = '';
    let planned: Story | undefined;
    try {
      if (maxUploadBytes && item.file.size > maxUploadBytes) {
        throw new RequestError(`${item.file.name} is ${formatBytes(item.file.size)}. The biggest file allowed here is ${formatBytes(maxUploadBytes)}.`, 'FILE_TOO_LARGE', 413);
      }
      const file = item.passphrase ? await encryptFileClientSide(item.file, item.passphrase) : item.file;
      const before = (await getAccounts()).filter((a) => a.status === 'ACTIVE').sort((a, b) => Number(b.usableBytes) - Number(a.usableBytes));

      const { data: slot } = await api.request<{ fileId: string; uploadOperationId: string; driveAccountId: string; googleEmail: string }>('/api/files/allocate', {
        method: 'POST',
        body: JSON.stringify({
          originalFilename: file.name,
          displayFilename: name,
          fileSizeBytes: file.size,
          mimeType: item.passphrase ? 'application/octet-stream' : file.type || 'application/octet-stream',
          ...(item.driveId ? { driveAccountId: item.driveId } : {}),
        }),
      });
      heldFor = slot.fileId;
      patch({ driveName: short(slot.googleEmail) });
      update({ driveId: slot.driveAccountId });
      void getAccounts(); // shows the space now held for this file

      const others = before.filter((a) => a.id !== slot.driveAccountId).slice(0, 3).map((a) => `${short(a.googleEmail)} ${formatBytes(a.usableBytes)}`);
      const room = before.find((a) => a.id === slot.driveAccountId);
      const story: Story = {
        tone: 'good',
        what: `${current.name} (${formatBytes(file.size)}) is safe on the ${short(slot.googleEmail)} drive.`,
        why: item.driveId
          ? 'You picked this drive yourself, so UCSS did not compare the others.'
          : `${short(slot.googleEmail)} had the most room: ${formatBytes(room?.usableBytes ?? 0)}.${others.length ? ` The others: ${others.join(', ')}.` : ' It is your only drive so far.'}`,
        without: 'You would open every Google account, compare the free space yourself, and later try to remember which one has the file.',
      };
      planned = story;
      if (queue.current.length === 0) tell({ ...story, tone: 'plain', what: `${current.name} (${formatBytes(file.size)}) is on its way to the ${short(slot.googleEmail)} drive.` });

      const form = new FormData();
      // Ids first: if the line breaks halfway, the server already knows which space to give back.
      form.append('fileId', slot.fileId);
      form.append('uploadOperationId', slot.uploadOperationId);
      form.append('displayFilename', name);
      form.append('file', file);
      await uploadWithProgress<FileDto>('/api/files/upload', form, (fraction) => patch({ fraction }), abort.current.signal);
      stories.current.set(id, story);
      update({ stage: 'done' });
      return { story };
    } catch (error) {
      let message = error instanceof Error ? error.message : 'Upload failed';
      const code = error instanceof RequestError ? error.code : '';
      if (heldFor && code === 'STOPPED') {
        // Tell the server Stop was meant, and hear whether it came in time.
        const answer = await api.request<{ saved: boolean }>(`/api/files/${heldFor}/cancel?stop=1`, { method: 'POST' }).then((r) => r.data, () => null);
        if (answer?.saved && planned) {
          stories.current.set(id, { ...planned, what: `Stop came too late: ${planned.what}` });
          update({ stage: 'done' });
          return { story: planned };
        }
        if (!answer) message = 'You stopped it, but UCSS could not be reached to confirm. Look in your files.';
      } else if (heldFor) {
        // If the request never reached the server, it still holds the space. Does nothing when the file did arrive.
        await api.request(`/api/files/${heldFor}/cancel`, { method: 'POST' }).catch(() => undefined);
      }
      const waiting = code === 'OFFLINE' || code === 'STOPPED';
      stories.current.set(id, {
        tone: 'bad',
        what: `${current.name} ${code === 'OFFLINE' ? 'may not have arrived' : 'was not saved'}. ${message}`,
        why: code === 'QUOTA_EXCEEDED' ? 'UCSS checks the room before sending anything, and every drive keeps a little space empty.'
          : code === 'TOKEN_EXPIRED' ? 'Google refused that drive, so UCSS marked it as unplugged. Your next upload goes to another one.'
          : 'UCSS only counts a file as saved after the drive confirms it has all of it.',
        without: waiting ? 'The space held for this file would stay blocked. UCSS gives it back by itself.' : 'You would find a broken or missing file days later.',
      });
      update({ stage: 'failed' });
      throw error;
    }
  };

  const start = useCallback(async (items: UploadItem[]) => {
    if (items.length === 0) return;
    queue.current.push(...items);
    if (running.current) {
      setState((s) => ({ ...s, total: s.total + items.length }));
      return;
    }
    running.current = true;
    justAsked.current = true;
    abort.current = new AbortController();
    const failures: Failure[] = [...unsaved.current];
    setState({ ...IDLE, running: true, total: items.length, failures: [...failures], earlier: failures.length });
    let finished = 0;
    while (queue.current.length > 0 || skipped.current.length > 0) {
      failures.push(...skipped.current.splice(0).map((item) => ({ item, message: 'Not sent, because you stopped.' })));
      const item = queue.current.shift();
      if (!item) { patch({ failures: [...failures] }); break; }
      // Files added after a Stop are wanted, so they get a fresh start.
      if (abort.current.signal.aborted) abort.current = new AbortController();
      try {
        await sendOne(item);
        finished++;
      } catch (error) {
        failures.push({ item, message: error instanceof Error ? error.message : 'Upload failed' });
      }
      patch({ finished, failures: [...failures] });
      if (finished % 10 === 0 || queue.current.length === 0) onChange();
    }
    running.current = false;
    unsaved.current = failures;
    patch({ running: false, finished, failures: [...failures] });
    onChange();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [getAccounts, onChange, maxUploadBytes]);

  return {
    state,
    job,
    start,
    stop: () => { skipped.current.push(...queue.current.splice(0)); abort.current.abort(); },
    dismiss: () => { unsaved.current = []; setState(IDLE); },
    // A deleted file must not stay named under the ships.
    forget: (filename: string) => setJob((j) => (j && j.stage !== 'moving' && j.name === filename.split('/').pop() ? null : j)),
    retry: () => { const again = state.failures.map((f) => f.item); unsaved.current = []; setState(IDLE); void start(again); },
    storyOf: (jobId: number) => stories.current.get(jobId),
  };
}
