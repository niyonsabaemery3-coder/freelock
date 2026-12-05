'use client';
import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import AuthForm from '../../components/AuthForm';

/* Used by the phone app and the PC app for "Continue with Google": log in here, then the token is handed back to the app. */
const OK = cb => /^(freelock:\/\/|http:\/\/(127\.0\.0\.1|localhost):\d+\/)/.test(cb);

export default function Link() {
  const [cb, setCb] = useState(''), [done, setDone] = useState(false);
  useEffect(() => { setCb(new URLSearchParams(location.search).get('cb') || ''); }, []);
  const finish = s => { if (!OK(cb)) return; setDone(true); location.href = cb + (cb.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(s.token); };
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-5 py-8">
      <div className="mb-6 flex items-center gap-2 text-2xl font-bold"><ShieldCheck className="text-brand" size={30} />FreeLock</div>
      {!OK(cb) ? <p className="text-danger">This link is not valid. Open it from the FreeLock app.</p>
        : done ? <p>Login done. You can go back to the FreeLock app now.</p>
        : <><p className="mb-5 text-muted">Log in to link this device to your account.</p><AuthForm onDone={finish} /></>}
    </main>
  );
}
