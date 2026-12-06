'use client';
import { useEffect, useState } from 'react';
import { Trash2, UserPlus, Users } from 'lucide-react';
import { btn, btn2, card, inp } from './ui';
import { api } from '../lib/store';

/* Owner-only: choose which other people (by their own FreeLock login) may manage THIS account's devices, and exactly what they may do.
   "Lock" lets them lock/unlock apps, folders, websites and rescan devices. "Remote access" lets them view/control a device's screen and open apps on it (not change the lock code, add admins or remove devices). */
export default function AdminsPanel() {
  const [list, setList] = useState(null), [email, setEmail] = useState(''), [lock, setLock] = useState(true), [remote, setRemote] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const load = () => api('/admins').then(r => setList(r.admins)).catch(e => setErr(e.message));
  useEffect(load, []);
  const add = async () => {
    setErr(''); setBusy(true);
    try { await api('/admins', { email, lock, remote }, 'PUT'); setEmail(''); load(); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const remove = async e => { try { await api('/admins/' + encodeURIComponent(e), null, 'DELETE'); load(); } catch (e) { setErr(e.message); } };
  return (
    <div className={card + ' p-3'}>
      <p className="mb-2 flex items-center gap-2 text-sm text-muted"><Users size={16} className="text-brand" />They log in with their own FreeLock account (sign up first if needed), then see your devices here with only what you allow. They never see or change your lock code.</p>
      {list && list.length > 0 && <div className="mb-3 divide-y divide-line rounded-xl border border-line">
        {list.map(a => (
          <div key={a.email} className="flex items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm">{a.email}</span>
            <span className="text-xs text-muted">{[a.perms.lock && 'Lock', a.perms.remote && 'Remote'].filter(Boolean).join(' + ')}</span>
            <button onClick={() => remove(a.email)} aria-label={`Remove ${a.email}`} className="rounded-lg p-1.5 text-danger hover:bg-soft"><Trash2 size={16} /></button>
          </div>))}
      </div>}
      <input className={inp + ' mb-2'} type="email" placeholder="Their email (their FreeLock login)" autoCapitalize="off" value={email} onChange={e => setEmail(e.target.value)} />
      <label className="mb-1.5 flex items-center gap-2 text-sm"><input type="checkbox" checked={lock} onChange={e => setLock(e.target.checked)} />Lock / unlock apps, folders, websites</label>
      <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={remote} onChange={e => setRemote(e.target.checked)} />Remote access (view screen, open apps)</label>
      {err && <p role="alert" className="mb-2 text-sm text-danger">{err}</p>}
      <button className={btn2 + ' w-full'} onClick={add} disabled={busy || !email.trim() || (!lock && !remote)}><UserPlus size={18} />Give access</button>
    </div>
  );
}
