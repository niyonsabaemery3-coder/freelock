'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FolderOpen, Lock, MonitorPlay, MonitorSmartphone, Settings, ShieldCheck } from 'lucide-react';
import { Users as UsersIcon } from 'lucide-react';
import AccountSwitcher from './AccountSwitcher';
import { useWorkspace } from '../lib/store';

const NAV = [['/users/', 'Users', UsersIcon], ['/', 'Devices', MonitorSmartphone], ['/lock/', 'Lock', Lock], ['/explore/', 'Explore', FolderOpen], ['/remote/', 'Remote', MonitorPlay], ['/settings/', 'Settings', Settings]];

export default function Shell({ title, right, err, children, publicAccess = false }) {
  const p = usePathname() || '/', on = h => (h === '/' ? p === '/' : p.startsWith(h));
  const perms = (useWorkspace({ requireAuth: false }).scope || {}).perms || { lock: true, remote: true, settings: true };
  const nav = publicAccess ? [] : NAV.filter(([h]) => (h !== '/lock/' || perms.lock) && (h !== '/remote/' || perms.remote));
  return (
    <div className="min-h-dvh md:flex">
      {!publicAccess && <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col gap-1 border-r border-line bg-surf p-4 md:flex">
        <div className="flex items-center gap-2 px-2 pb-4 text-xl font-bold"><ShieldCheck className="text-brand" />FreeLock</div>
        {nav.map(([h, t, I]) => <Link key={h} href={h} aria-current={on(h) ? 'page' : undefined}
          className={`flex h-11 items-center gap-3 rounded-xl px-3 font-semibold ${on(h) ? 'bg-soft text-brand' : 'text-muted hover:bg-soft'}`}><I size={20} />{t}</Link>)}
      </aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-bg px-4">
          <ShieldCheck className="text-brand md:hidden" /><h1 className="flex-1 truncate text-lg font-semibold">{title}</h1>{right}
        </header>
        <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-4 pb-24 md:pb-8">
          {!publicAccess && <AccountSwitcher />}
          {err && <p role="alert" className="mb-3 rounded-xl bg-soft px-3 py-2 text-sm text-danger">{err}</p>}
          {children}
        </main>
      </div>
      {!publicAccess && <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-line bg-surf pb-[env(safe-area-inset-bottom)] md:hidden">
        {nav.map(([h, t, I]) => <Link key={h} href={h} aria-current={on(h) ? 'page' : undefined}
          className={`flex h-16 flex-col items-center justify-center gap-0.5 text-xs font-semibold ${on(h) ? 'text-brand' : 'text-muted'}`}><I size={22} />{t}</Link>)}
      </nav>}
    </div>
  );
}
