import React, { useEffect, useId, useRef } from 'react';
import { X } from './icons';

let leaving: number | undefined;

/** Every dialog: a native <dialog>, so the browser keeps focus inside, closes on Esc and returns focus after. */
export function Sheet({ title, intro, onClose, children, width = 560, tone = 'bg-signal' }: {
  title: string; intro?: React.ReactNode; onClose: () => void; children: React.ReactNode; width?: number; tone?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const close = useRef(onClose);
  close.current = onClose;
  // Back (the button, or the swipe on a phone) closes the window instead of leaving the site.
  useEffect(() => {
    clearTimeout(leaving);
    if (!history.state?.sheet) history.pushState({ sheet: true }, '');
    const back = () => close.current();
    window.addEventListener('popstate', back);
    return () => {
      window.removeEventListener('popstate', back);
      // Closed by hand: take our history step away again, unless another window is open or has just opened.
      leaving = window.setTimeout(() => { if (history.state?.sheet && !document.querySelector('dialog[open]')) history.back(); });
    };
  }, []);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    // showModal() focuses the first button, which undoes React's autoFocus, so the field is picked here.
    dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    document.documentElement.style.overflow = 'hidden';
    return () => { dialog.close(); if (!document.querySelector('dialog[open]')) document.documentElement.style.overflow = ''; };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} className="sheet" style={{ ['--w' as string]: `${width}px` }}
      onCancel={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); onClose(); }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`${tone} px-5 sm:px-7 pt-5 pb-5 flex items-start justify-between gap-4 shrink-0`}>
        <div className="min-w-0">
          <h2 id={id} className="text-[28px] sm:text-[32px] break-words line-clamp-3" title={title}>{title}</h2>
          {intro && <div className="mt-2 text-[15px] leading-snug max-w-[56ch]">{intro}</div>}
        </div>
        <button type="button" className="icon-btn shrink-0 -mr-2 -mt-1 hover:!bg-white" onClick={onClose} aria-label="Close"><X className="h-6 w-6" /></button>
      </div>
      <div className="px-5 sm:px-7 py-5 overflow-y-auto grow">{children}</div>
    </dialog>
  );
}

/** What just went wrong, inside a dialog. */
export const Problem = ({ children }: { children: React.ReactNode }) => (
  <p role="alert" className="rounded-md bg-crane-pale border-2 border-crane-deep px-3.5 py-2.5 text-[15px] font-semibold">{children}</p>
);
