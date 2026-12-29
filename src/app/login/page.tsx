'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';

import { useSession } from '@/components/shell/SessionProvider';
import { WorkspaceOnboarding } from '@/features/onboarding/WorkspaceOnboarding';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export default function LoginPage() {
  const router = useRouter();
  const { session, loading, refreshSession } = useSession();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (session?.mode === 'supabase' && session.actor) router.replace('/');
  }, [session, router]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      if (mode === 'signup') {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email, password,
          options: { emailRedirectTo: window.location.origin + '/auth/callback' },
        });
        if (signUpError) throw signUpError;
        if (!data.session) {
          setNotice('Check your email for a confirmation link. If you already have an account, sign in instead.');
          setMode('signin');
          setPassword('');
          return;
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
        if (signInError) throw signInError;
      }
      setPassword('');
      await refreshSession();
      router.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to continue.');
    } finally {
      setBusy(false);
    }
  };

  if (session?.mode === 'supabase' && session.authEmail && !session.actor) {
    return <div className="max-w-md mx-auto mt-12 px-4"><WorkspaceOnboarding email={session.authEmail} verified={session.authEmailVerified} /></div>;
  }

  return (
    <div className="max-w-md mx-auto mt-12 px-4">
      <div className="cadence-surface p-6 space-y-4">
        <div>
          <h1 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {mode === 'signup' ? 'Create a Cadence account' : 'Sign in to Cadence'}
          </h1>
          <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>
            Create your own workspace or join one with an invitation.
          </p>
        </div>
        {loading ? <p role="status" className="text-sm">Checking session...</p> : session?.mode === 'demo' ? (
          <div className="p-3 rounded text-xs space-y-2" style={{ backgroundColor: 'var(--bg-banner)', color: 'var(--ink-banner)', border: '1px solid var(--bg-banner-border)' }}>
            <p className="font-medium">Local synthetic demo mode is active.</p>
            <p>No Supabase credentials are configured. Use the persona switcher to inspect different roles.</p>
            <Link href="/" className="cadence-btn-secondary text-xs mt-1">Return to overview</Link>
          </div>
        ) : session?.mode === 'unconfigured' ? (
          <div className="p-3 rounded text-xs" style={{ backgroundColor: 'var(--status-warn-bg)', color: 'var(--status-warn-text)' }}>
            {session.setupMessage}
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
            {error ? <div className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>{error}</div> : null}
            {notice ? <p className="text-sm" role="status" style={{ color: 'var(--ink-secondary)' }}>{notice}</p> : null}
            <div>
              <label htmlFor="login-email" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Email</label>
              <input id="login-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="cadence-input w-full" />
            </div>
            <div>
              <label htmlFor="login-password" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>Password</label>
              <input id="login-password" type="password" required minLength={mode === 'signup' ? 8 : undefined} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} className="cadence-input w-full" />
            </div>
            <button type="submit" disabled={busy} className="cadence-btn-primary w-full">
              {busy ? 'Please wait...' : mode === 'signup' ? 'Create account' : 'Sign in'}
            </button>
            <button type="button" disabled={busy} className="cadence-btn-secondary w-full" onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setError(null); setNotice(null); }}>
              {mode === 'signin' ? 'Create an account' : 'Already have an account? Sign in'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
