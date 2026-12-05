'use client';
import { useEffect, useRef, useState } from 'react';
import { LogIn, UserPlus } from 'lucide-react';
import { btn, btn2, inp } from './ui';
import { api } from '../lib/store';

/* Email + password (saved as a login token, never the password) and "Continue with Google". onDone(session) runs after success. */
export default function AuthForm({ onDone }) {
  const [mode, setMode] = useState('login'), [email, setEmail] = useState(''), [pw, setPw] = useState(''), [e, setE] = useState(''), [busy, setBusy] = useState(false), [gid, setGid] = useState('');
  const gbtn = useRef(null);
  const run = async (path, body) => { setBusy(true); setE(''); try { onDone(await api(path, body)); } catch (x) { setE(x.message); setBusy(false); } };

  useEffect(() => { api('/config').then(c => setGid(c.googleClientId || '')).catch(() => {}); }, []);
  useEffect(() => {
    if (!gid) return;
    const init = () => { if (!window.google || !gbtn.current) return; window.google.accounts.id.initialize({ client_id: gid, callback: r => run('/auth/google', { credential: r.credential }) });
      window.google.accounts.id.renderButton(gbtn.current, { theme: 'outline', size: 'large', width: Math.min(340, gbtn.current.offsetWidth || 340), text: 'continue_with' }); };
    if (window.google) return init();
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = init; document.head.appendChild(s);
  }, [gid]);

  return (
    <form onSubmit={ev => { ev.preventDefault(); run(mode === 'login' ? '/auth/login' : '/auth/signup', { email, password: pw }); }}>
      <label htmlFor="em" className="mb-1 block text-sm font-semibold">Email</label>
      <input id="em" type="email" autoComplete="email" required className={inp + ' mb-3'} value={email} onChange={x => setEmail(x.target.value)} placeholder="you@example.com" />
      <label htmlFor="pw" className="mb-1 block text-sm font-semibold">Password</label>
      <input id="pw" type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={6} className={inp + ' mb-3'} value={pw} onChange={x => setPw(x.target.value)} />
      {e && <p role="alert" className="mb-3 text-sm text-danger">{e}</p>}
      <button className={btn + ' w-full'} disabled={busy}>{mode === 'login' ? <LogIn size={18} /> : <UserPlus size={18} />}{busy ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}</button>
      {gid && <><p className="my-3 text-center text-sm text-muted">or</p><div ref={gbtn} className="flex min-h-11 justify-center" /></>}
      <button type="button" className={btn2 + ' mt-3 w-full'} onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setE(''); }}>{mode === 'login' ? 'New here? Create an account' : 'I already have an account'}</button>
    </form>
  );
}
