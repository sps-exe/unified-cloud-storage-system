import React from 'react';
import { HardDrive, LogOut, ShieldCheck, Folder, Trash2 } from './icons';
import { Logo } from './Logo';
import { MotionButton } from './MotionButton';

interface NavbarProps {
  userEmail: string;
  isSample: boolean;
  activeAccountsCount: number;
  onOpenAccounts: () => void;
  onOpenAdmin: () => void;
  onOpenWebdav: () => void;
  onOpenAllFiles: () => void;
  onLogout: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({ userEmail, isSample, activeAccountsCount, onOpenAccounts, onOpenAdmin, onOpenWebdav, onOpenAllFiles, onLogout }) => {
  const items = [
    { label: 'Drives', full: `Drives, ${activeAccountsCount} connected`, count: activeAccountsCount, Icon: HardDrive, onClick: onOpenAccounts },
    { label: 'Clean up', full: 'Clean up: files already in your drives', Icon: Trash2, onClick: onOpenAllFiles },
    { label: 'Open as a folder', full: 'Open as a folder on this computer', Icon: Folder, onClick: onOpenWebdav },
    { label: 'Check-up', full: 'Check-up', Icon: ShieldCheck, onClick: onOpenAdmin },
  ];
  return (
    <header className="bg-ink text-white sticky top-0 z-30">
      <div className="px-1 min-[360px]:px-3 sm:px-6 h-16 flex items-center gap-1 min-[360px]:gap-2 sm:gap-4">
        <span className="flex items-center gap-2.5 mr-auto min-w-0">
          <Logo className="h-10 w-10 shrink-0 hidden min-[360px]:block" />
          <span className="display text-2xl hidden min-[430px]:inline">UCSS</span>
        </span>
        <nav aria-label="Main" className="flex items-center gap-0.5 sm:gap-1">
          {items.map(({ label, full, count, Icon, onClick }) => (
            <button key={label} onClick={onClick} aria-label={full} title={full}
              className="h-11 min-w-[44px] px-2.5 sm:px-3.5 rounded-md inline-flex items-center justify-center gap-2 text-[15px] font-semibold hover:bg-signal hover:text-ink transition-colors focus-visible:!outline-signal">
              <Icon className="h-5 w-5" />
              <span className="hidden lg:inline">{label}</span>
              {count !== undefined && <span className="min-w-[22px] px-1.5 rounded bg-signal text-ink text-sm font-extrabold leading-[22px] text-center">{count}</span>}
            </button>
          ))}
        </nav>
        <MotionButton className="h-11 min-w-[44px] px-2.5 rounded-md inline-flex items-center justify-center gap-2 text-[15px] font-semibold hover:bg-signal hover:text-ink focus-visible:!outline-signal" />
        <span className="hidden xl:block text-sm max-w-[220px] truncate text-white/85" title={isSample ? undefined : userEmail}>{isSample ? 'Sample visitor' : userEmail}</span>
        <button onClick={onLogout} aria-label={isSample ? 'Leave the sample' : 'Sign out'} title={isSample ? 'Leave the sample' : 'Sign out'}
          className="h-11 min-w-[44px] px-2.5 rounded-md inline-flex items-center justify-center gap-2 text-[15px] font-semibold hover:bg-crane-deep transition-colors focus-visible:!outline-signal">
          <LogOut className="h-5 w-5" /><span className="hidden lg:inline">{isSample ? 'Leave' : 'Sign out'}</span>
        </button>
      </div>
    </header>
  );
};
