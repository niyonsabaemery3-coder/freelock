'use client';
import { ShieldCheck } from 'lucide-react';
import AuthForm from '../../components/AuthForm';
import { getToken, setSession } from '../../lib/store';
import { useEffect } from 'react';

function getNextPath() {
  const next = new URLSearchParams(location.search).get('next');
  if (!next) return '/';
  try {
    const destination = new URL(next, location.origin);
    return destination.origin === location.origin
      ? destination.pathname + destination.search + destination.hash
      : '/';
  } catch {
    return '/';
  }
}

export default function Login() {
  useEffect(() => { if (getToken()) location.replace(getNextPath()); }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-5 py-8">
      <div className="mb-6 flex items-center gap-2 text-2xl font-bold"><ShieldCheck className="text-brand" size={30} />FreeLock</div>
      <p className="mb-5 text-muted">Log in once. Your phones and computers stay linked to your account.</p>
      <AuthForm onDone={s => { setSession(s); location.replace(getNextPath()); }} />
    </main>
  );
}
