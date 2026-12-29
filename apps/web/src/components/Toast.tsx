import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle, X } from './icons';

export type ToastType = 'success' | 'error' | 'info';

interface ToastItem { id: number; type: ToastType; message: string }

interface ToastContextValue {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);
let nextId = 1;

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const box = useRef<HTMLDivElement>(null);

  // Shown as a popover so messages stay above open dialogs.
  useEffect(() => {
    const el = box.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!el?.showPopover) return;
    el.setAttribute('popover', 'manual');
    if (el.matches(':popover-open')) el.hidePopover!();
    if (toasts.length > 0) el.showPopover();
  }, [toasts]);

  const remove = useCallback((id: number) => setToasts((prev) => prev.filter((t) => t.id !== id)), []);
  const show = useCallback((type: ToastType, message: string) => {
    const id = nextId++;
    setToasts((prev) => [...prev.filter((t) => t.message !== message).slice(-2), { id, type, message }]);
    setTimeout(() => remove(id), Math.max(4500, message.length * 75)); // long enough to read
  }, [remove]);
  const value = useMemo<ToastContextValue>(() => ({
    success: (m) => show('success', m), error: (m) => show('error', m), info: (m) => show('info', m),
  }), [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div ref={box} className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`mt-2 flex items-start gap-3 pl-4 pr-1.5 py-1.5 rounded-md text-white border-2 border-white ${t.type === 'error' ? 'bg-crane-deep' : t.type === 'success' ? 'bg-go' : 'bg-ink'}`}>
            {t.type === 'success' ? <CheckCircle2 className="h-5 w-5 mt-2.5 shrink-0" /> : <AlertCircle className="h-5 w-5 mt-2.5 shrink-0" />}
            <span className="grow py-2 text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]">{t.message}</span>
            <button onClick={() => remove(t.id)} className="h-10 w-10 grid place-items-center rounded shrink-0 hover:bg-white/20 focus-visible:!outline-white" aria-label="Dismiss message"><X className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used within a ToastProvider');
  return context;
}
