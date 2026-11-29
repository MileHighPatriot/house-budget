import { useState, type FormEvent } from 'react';
import { supabase } from '../lib/remote/supabase';

/** The only thing a signed-out visitor sees. There is no sign-up: members are added by hand. */
export function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!supabase || busy) return;
    setBusy(true);
    setError('');
    const { error: failed } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (failed) {
      setError(
        /fetch|network/i.test(failed.message)
          ? 'Could not reach the server. Check the connection and try again.'
          : 'That email and password did not match. Try again.',
      );
    }
  };

  return (
    <main className="main" data-view="login">
      <section className="card" style={{ maxWidth: 420, margin: '10vh auto 0' }}>
        <h1 style={{ fontSize: 22, marginBottom: 4 }}>House Budget</h1>
        <p className="note">Sign in to see the household’s budget.</p>
        <form onSubmit={submit}>
          <label className="field">
            <span>Email</span>
            <input type="email" name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field">
            <span>Password</span>
            <input type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </section>
    </main>
  );
}
