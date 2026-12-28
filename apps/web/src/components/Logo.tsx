/** A U-shaped berth with one container being lowered into it. A dark tile, so it also reads on yellow. */
export const Logo = ({ className = 'h-10 w-10' }: { className?: string }) => (
  <svg viewBox="0 0 48 48" className={className} aria-hidden>
    <rect x="1" y="1" width="46" height="46" rx="10" fill="#101b3a" stroke="#ffc21a" strokeWidth="2" />
    <path d="M7 16v15a10 10 0 0 0 10 10h14a10 10 0 0 0 10-10V16h-7v14a4 4 0 0 1-4 4H18a4 4 0 0 1-4-4V16z" fill="#ffc21a" />
    <path d="M17 9h14v19H17z" fill="#f0451e" />
    <path d="M21 12v13M24 12v13M27 12v13" stroke="#101b3a" strokeWidth="1.5" />
  </svg>
);
