'use client';
import { useCallback, useEffect, useState } from 'react';
import { Lock, Moon, Search, Trash2 } from 'lucide-react';
import { AppIcon } from './AppList';
import { Sentinel, btn2, card, inp } from './ui';
import { api } from '../lib/store';

/* Apps of the connected device. Tap one: it opens on the device by itself (the phone / computer wakes up first), so you do not have to hunt for it on the mirrored screen. */
export default function LaunchPanel({ dev, send, note }) {
  const [q, setQ] = useState(''), [qd, setQd] = useState(''), [items, setItems] = useState([]), [next, setNext] = useState(null), [busy, setBusy] = useState(true), [err, setErr] = useState(''), [opening, setOpening] = useState('');
  useEffect(() => { const t = setTimeout(() => setQd(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const load = useCallback(async (offset, fresh) => {
    setBusy(true);
    try { const r = await api(`/devices/${dev.devId}/apps?offset=${offset}&limit=${fresh ? 16 : 24}&q=${encodeURIComponent(qd)}`); setItems(p => (fresh ? r.items : [...p, ...r.items])); setNext(r.next); setErr(''); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  }, [dev.devId, qd]);
  useEffect(() => { setItems([]); load(0, true); }, [load]);

  /* Tap = it opens now. A locked app is first opened for 10 minutes for you (one quick request), then the launch is sent at once: no extra wake-up step and no waiting time.
     The phone wakes its own screen when it launches an app, and a computer does not need it. */
  const open = a => {
    setOpening(a.n);
    const go = () => send({ t: 'launch', n: a.n, p: a.p });
    if (a.on) api(`/devices/${dev.devId}/allow`, { kind: 'apps', n: a.n, minutes: 10 }).catch(() => {}).then(go); else go();
    setTimeout(() => setOpening(''), 2500);
  };
  const remove = a => {
    if (window.confirm(`Uninstall ${a.n} from ${dev.name}? You will confirm it on the device screen.`)) send({ t: 'uninstall', n: a.n, p: a.p });
  };
  return (
    <section className="mt-4" aria-label={`Apps on ${dev.name}`}>
      <h3 className="mb-1 px-1 font-semibold">Open an app on {dev.name}</h3>
      <div className="mb-2 flex gap-2">
        <div className="relative flex-1"><Search size={18} className="absolute left-3 top-2.5 text-muted" /><input className={inp + ' h-10 pl-10'} type="search" placeholder="Search apps" aria-label="Search apps" value={q} onChange={e => setQ(e.target.value)} /></div>
        <button className={btn2 + ' h-10 px-3'} onClick={() => send({ t: 'wake' })} title="Turn the screen on" aria-label="Wake the screen"><Moon size={18} /></button>
      </div>
      {note && <p role="status" className="mb-2 rounded-xl bg-soft px-3 py-2 text-sm">{note}</p>}
      {items.length > 0 && <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 md:grid-cols-6">
        {items.map(a => (
          <div key={a.n + a.p} className="relative">
          <button onClick={() => open(a)} aria-label={`Open ${a.n}`} className={card + ' flex h-full w-full flex-col items-center gap-1 p-2 text-center active:scale-95 ' + (opening === a.n ? 'ring-2 ring-brand' : '')}>
            <AppIcon app={a} size={44} />
            <span className="line-clamp-2 w-full break-words text-xs font-medium leading-tight">{a.n}</span>
            {a.on && <Lock size={12} className="absolute right-1.5 top-1.5 text-brand" />}
          </button>
          <button onClick={() => remove(a)} aria-label={`Uninstall ${a.n}`} title="Uninstall" className="absolute left-0 top-0 p-2 text-muted hover:text-danger"><Trash2 size={14} /></button>
          </div>))}
      </div>}
      {!items.length && !busy && <p className="py-4 text-center text-sm text-muted">{err || 'No apps found'}</p>}
      {err && items.length > 0 && <p role="alert" className="mt-2 text-sm text-danger">{err}</p>}
      <Sentinel onVisible={() => next !== null && !busy && load(next, false)} disabled={next === null || busy || !!err} />
      <p className="mt-2 px-1 text-xs text-muted">The app opens on the device, even if the screen is off. If the phone has a screen lock, the lock screen shows first: enter the phone's own PIN here to continue.</p>
    </section>
  );
}
