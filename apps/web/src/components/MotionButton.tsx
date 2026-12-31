import { setMoving, useMoving } from '../lib/motion';
import { Pause, Play } from './icons';

export function MotionButton({ className }: { className: string }) {
  const moving = useMoving();
  const Icon = moving ? Pause : Play;
  const label = moving ? 'Pause movement' : 'Play movement';
  return (
    <button type="button" className={className} onClick={() => setMoving(!moving)} title={label} aria-label={label}>
      <Icon className="h-5 w-5" />
      <span className={moving ? 'sr-only' : 'sr-only sm:not-sr-only'}>{label}</span>
    </button>
  );
}
