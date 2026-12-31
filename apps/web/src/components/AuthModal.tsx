import React, { useState } from 'react';
import { Check } from './icons';
import { api } from '../lib/api';
import { Problem, Sheet } from './Sheet';

interface AuthModalProps {
  onSuccess: () => void;
  onClose: () => void;
  register: boolean;
  registrationOpen: boolean;
  firstRun: boolean;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onSuccess, onClose, register, registrationOpen, firstRun }) => {
  const [isRegister, setIsRegister] = useState(register);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rules: Array<[string, boolean]> = [
    ['8 characters', password.length >= 8],
    ['a capital letter', /[A-Z]/.test(password)],
    ['a small letter', /[a-z]/.test(password)],
    ['a number', /[0-9]/.test(password)],
    ['a sign like ! or #', /[^A-Za-z0-9]/.test(password)],
  ];
  const ready = !isRegister || rules.every(([, ok]) => ok);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return setError('The password still needs something from the list below.');
    setLoading(true);
    setError(null);
    try {
      const { data } = await api.request<{ accessToken: string; refreshToken?: string }>(isRegister ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password, ...(isRegister && displayName.trim() ? { displayName: displayName.trim() } : {}) }),
      });
      api.setToken(data.accessToken);
      api.setRefreshToken(data.refreshToken ?? null);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work');
      setLoading(false);
    }
  };

  return (
    <Sheet title={isRegister ? 'Create your account' : 'Sign in'} onClose={onClose} width={460} intro={!isRegister ? undefined : firstRun ? 'You are the first one here. This account opens your new UCSS.' : 'Next you connect your first Google Drive.'}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Problem>{error}</Problem>}
        {isRegister && <div><label className="label" htmlFor="au-name">Your name (you can leave this empty)</label><input id="au-name" className="field" value={displayName} maxLength={100} autoComplete="name" onChange={(e) => setDisplayName(e.target.value)} /></div>}
        <div><label className="label" htmlFor="au-mail">Email</label><input id="au-mail" type="email" required className="field" value={email} autoComplete="username" onChange={(e) => setEmail(e.target.value)} /></div>
        <div>
          <label className="label" htmlFor="au-pass">Password</label>
          <input id="au-pass" type="password" required className="field" value={password} autoComplete={isRegister ? 'new-password' : 'current-password'} onChange={(e) => setPassword(e.target.value)} />
          {isRegister && (
            <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="The password needs">
              {rules.map(([rule, ok]) => <li key={rule} className={`text-sm px-2.5 py-1 rounded inline-flex items-center gap-1 font-semibold ${ok ? 'bg-go text-white' : 'bg-quay text-ink'}`}>{ok && <Check className="h-3.5 w-3.5" />}{rule}<span className="sr-only">{ok ? ', done' : ', missing'}</span></li>)}
            </ul>
          )}
        </div>
        <button type="submit" className="btn btn-main w-full" disabled={loading}>{loading ? 'One moment' : isRegister ? 'Create account' : 'Sign in'}</button>
        {isRegister && <p className="text-sm text-center">By creating an account you accept the <a className="underline" href="/terms.html" target="_blank">terms</a> and <a className="underline" href="/privacy.html" target="_blank">privacy page</a>.</p>}
        <div className="text-center">
          {!registrationOpen && !isRegister ? <p className="note">This server takes no new accounts. Ask its owner to let you in.</p>
            : <button type="button" className="btn btn-quiet" onClick={() => { setIsRegister(!isRegister); setError(null); }}>{isRegister ? 'I already have an account' : 'I need an account'}</button>}
        </div>
      </form>
    </Sheet>
  );
};
