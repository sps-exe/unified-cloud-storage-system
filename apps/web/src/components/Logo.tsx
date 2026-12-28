/** A U-shaped berth with one container being lowered into it. */
export const Logo = ({ className = 'h-10 w-10' }: { className?: string }) => (
  <svg viewBox="0 0 48 48" className={className} aria-hidden>
    <rect width="48" height="48" rx="10" fill="#ffc21a" />
    <path d="M9 14v17a8 8 0 0 0 8 8h14a8 8 0 0 0 8-8V14h-8v15a2 2 0 0 1-2 2H19a2 2 0 0 1-2-2V14z" fill="#101b3a" />
    <path d="M19.5 9h9v17h-9z" fill="#f0451e" />
    <path d="M22 12v11M26 12v11" stroke="#101b3a" strokeWidth="1.5" />
  </svg>
);
