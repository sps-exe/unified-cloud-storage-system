import { useSyncExternalStore } from 'react';

/** Movement follows the computer's setting until the visitor says otherwise with the button. */
const KEY = 'ucss-motion';
const system = window.matchMedia('(prefers-reduced-motion: reduce)');
const listeners = new Set<() => void>();

function apply() {
  const saved = localStorage.getItem(KEY);
  document.documentElement.dataset.motion = saved === 'on' || saved === 'off' ? saved : system.matches ? 'off' : 'on';
  listeners.forEach((tell) => tell());
}
apply();
system.addEventListener('change', apply);

export const still = () => document.documentElement.dataset.motion === 'off';
export function setMoving(on: boolean) {
  localStorage.setItem(KEY, on ? 'on' : 'off');
  apply();
}
export const useMoving = () => useSyncExternalStore(
  (tell) => { listeners.add(tell); return () => listeners.delete(tell); },
  () => !still(),
);
