import type { UploadState } from '../lib/use-uploads';
import { CheckCircle2, X } from './icons';

/** What the running upload is doing right now, and anything that did not make it. */
export function UploadBar({ state: s, onStop, onRetry, onDismiss }: { state: UploadState; onStop: () => void; onRetry: () => void; onDismiss: () => void }) {
  if (!s.running && s.total === 0) return null;
  const handing = s.fraction >= 1;
  if (s.running) {
    return (
      <div className="bg-white border-b-4 border-ink px-4 sm:px-6 py-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <div className="grow min-w-[220px]">
          <p className="text-[15px] font-bold [overflow-wrap:anywhere]">
            {s.total > 1 && `File ${Math.min(s.finished + s.failures.length - s.earlier + 1, s.total)} of ${s.total}: `}{s.name}
          </p>
          <p className="text-sm text-ink-soft">
            {!s.driveName ? 'Comparing the room on your drives' : handing ? `UCSS is handing it to the ${s.driveName} drive` : `Going to the ${s.driveName} drive, ${Math.round(s.fraction * 100)}%`}
          </p>
          <div className="mt-2 h-3 bg-quay border-2 border-ink overflow-hidden" role="progressbar" aria-label={`Upload of ${s.name}`} aria-valuenow={Math.round(s.fraction * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className={`h-full w-full bg-crane origin-left transition-transform duration-200 ${handing ? 'animate-pulse' : ''}`} style={{ transform: `scaleX(${s.fraction})` }} />
          </div>
        </div>
        <button className="btn btn-plain" onClick={onStop}>Stop</button>
      </div>
    );
  }
  return (
    <div className="bg-white border-b-4 border-ink px-4 sm:px-6 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-[15px] font-bold flex items-center gap-2 mr-auto" role="status">
          {s.failures.length === 0 && <CheckCircle2 className="h-5 w-5 text-go" />}
          {s.finished > 0 && `${s.finished} ${s.finished === 1 ? 'file' : 'files'} saved. `}
          {s.failures.length > 0 && `${s.failures.length} not saved.`}
        </p>
        {s.failures.length > 0 && <button className="btn btn-ink" onClick={onRetry}>Try {s.failures.length === 1 ? 'it' : 'them'} again</button>}
        <button className="icon-btn" onClick={onDismiss} aria-label="Hide this"><X className="h-5 w-5" /></button>
      </div>
      {s.failures.length > 0 && (
        <ul className="mt-2 max-h-40 overflow-y-auto text-sm space-y-1.5">
          {s.failures.map((f, i) => <li key={i} className="[overflow-wrap:anywhere]"><strong>{f.item.relativePath}</strong>: {f.message}</li>)}
        </ul>
      )}
    </div>
  );
}
