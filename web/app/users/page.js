'use client';
import { useEffect, useState } from 'react';
import Shell from '../../components/Shell';
import { btn2, card, inp } from '../../components/ui';
import { api } from '../../lib/store';

export default function UsersPage() {
  const [items, setItems] = useState(null), [err, setErr] = useState(''), [pick, setPick] = useState(''), [key, setKey] = useState('');
  useEffect(() => {
    const load = () => api('/admin/devices').then(r => { setItems(r.items); setErr(''); }).catch(e => setErr(e.message));
    load(); const t = setInterval(load, 8000); return () => clearInterval(t);
  }, []);
  const go = d => {
    try { sessionStorage.setItem('fl-key-' + d.devId, key); } catch {}
    window.location.assign(`/remote/?invite=${d.devId}&type=${d.type === 'phone' ? 'phone' : 'desktop'}`);
  };
  return (
    <Shell title="Users" err={err}>
      {items && !items.length && <p className="text-muted">No devices yet.</p>}
      {(items || []).map(d => (
        <div key={d.devId} className={card + ' mb-2 p-3'}>
          <button className="flex w-full justify-between text-left" onClick={() => { setPick(d.devId); setKey(''); }}>
            <b>{d.name}</b><span className={d.online ? 'text-ok' : 'text-muted'}>{d.online ? 'Online' : 'Offline'}</span>
          </button>
          {pick === d.devId && (
            <div className="mt-2 flex gap-2">
              <input autoFocus type="password" className={inp} placeholder="Secret key of this device" aria-label="Secret key" value={key} onChange={e => setKey(e.target.value)} onKeyDown={e => e.key === 'Enter' && key && go(d)} />
              <button className={btn2} disabled={!key} onClick={() => go(d)}>Connect</button>
            </div>)}
        </div>))}
    </Shell>
  );
}
