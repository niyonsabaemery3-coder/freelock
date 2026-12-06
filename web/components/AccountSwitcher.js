'use client';
import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { Select } from './ui';
import { api, getAs, setAs } from '../lib/store';

/* Only shown to people who manage more than one account (their own + any they were added to as an IT admin). Switches every screen to that account's devices. */
export default function AccountSwitcher() {
  const [accounts, setAccounts] = useState(null);
  useEffect(() => { api('/accounts').then(r => setAccounts(r.accounts)).catch(() => setAccounts([])); }, []);
  if (!accounts || accounts.length < 2) return null;
  const cur = getAs() || accounts.find(a => a.self)?.id || '';
  return (
    <div className="mb-3 flex items-center gap-2 rounded-xl border border-line bg-surf px-3 py-2">
      <Users size={18} className="shrink-0 text-brand" />
      <span className="min-w-0 flex-1 text-sm text-muted">Managing</span>
      <Select label="Account" value={cur} onChange={id => setAs(id === accounts.find(a => a.self)?.id ? '' : id)}
        options={accounts.map(a => [a.id, a.self ? `${a.name} (you)` : `${a.name || a.email} - ${[a.perms.lock && 'Lock', a.perms.remote && 'Remote'].filter(Boolean).join(' + ')}`])} />
    </div>
  );
}
