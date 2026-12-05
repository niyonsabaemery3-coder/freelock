'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import { Checkbox, Empty, Sentinel, Skeleton, card } from './ui';
import { api } from '../lib/store';

const FIRST = 8, MORE = 20;     // 8 apps at once, then 20 more each time the person scrolls to the end

/* the real icon of the app, as the device sent it; the letter only shows if the device had no icon for it */
export function AppIcon({ app, size = 40 }) {
  const [bad, setBad] = useState(false);
  return app.i && !bad
    ? <img src={'data:image/png;base64,' + app.i} alt="" width={size} height={size} onError={() => setBad(true)} className="shrink-0 rounded-xl object-contain" style={{ width: size, height: size }} />
    : <span className="grid shrink-0 place-items-center rounded-xl bg-soft font-bold text-brand" style={{ width: size, height: size }}>{app.n.slice(0, 1).toUpperCase()}</span>;
}

/* The apps installed on one device, paged by the server. Tick = locked on that device. */
export default function AppList({ dev, q = '', show = 'all', extra, onError, onChanged }) {
  const [items, setItems] = useState([]), [next, setNext] = useState(null), [total, setTotal] = useState(0), [busy, setBusy] = useState(true), [err, setErr] = useState('');
  const run = useRef(0), did = dev.devId;

  const fetchPage = useCallback(async (offset, limit, fresh) => {
    const id = fresh ? ++run.current : run.current;
    setBusy(true);
    try {
      const r = await api(`/devices/${did}/apps?offset=${offset}&limit=${limit}&show=${show}&q=${encodeURIComponent(q)}`);
      if (id !== run.current) return;            // an older answer (the person typed or changed device meanwhile)
      setItems(p => (fresh ? r.items : [...p, ...r.items])); setNext(r.next); setTotal(r.total); setErr('');
    } catch (e) { if (id === run.current) setErr(e.message); }
    if (id === run.current) setBusy(false);
  }, [did, q, show]);

  useEffect(() => { setItems([]); setNext(null); fetchPage(0, FIRST, true); }, [fetchPage]);
  const more = useCallback(() => { if (next !== null && !busy) fetchPage(next, MORE, false); }, [next, busy, fetchPage]);

  const toggle = async a => {
    const on = !a.on, put = v => setItems(p => p.map(x => (x.n === a.n && x.p === a.p ? { ...x, on: v } : x)));
    put(on);
    try { await api('/lock', { kind: 'apps', n: a.n, p: a.p, set: { [did]: on } }); onChanged && onChanged(); }
    catch (e) { put(!on); onError && onError(e.message); }
  };

  if (!items.length && busy) return <Skeleton rows={FIRST} />;
  if (err && !items.length) return <Empty icon={LayoutGrid} text={err} />;
  if (!items.length) return <Empty icon={LayoutGrid} text={q || show === 'locked' ? 'No results' : 'Waiting for this device to send its apps...'} />;
  return (<>
    <p className="mb-1.5 px-1 text-sm text-muted">{total} app{total === 1 ? '' : 's'}{dev.online ? '' : ' · offline: changes apply when it connects'}</p>
    <div className={card + ' divide-y divide-line'}>
      {items.map(a => (
        <div key={a.n + a.p} className="flex items-center">
          <button role="checkbox" aria-checked={a.on} aria-label={`${a.on ? 'Unlock' : 'Lock'} ${a.n}`} onClick={() => toggle(a)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 text-left">
            <AppIcon app={a} />
            <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{a.n}</b>{a.p && <small className="block truncate text-muted">{a.p}</small>}</span>
            <Checkbox on={a.on} />
          </button>
          {extra && extra(a)}
        </div>))}
    </div>
    {busy && <div className="mt-2"><Skeleton rows={3} /></div>}
    {err && <p role="alert" className="mt-2 text-sm text-danger">{err} <button className="font-semibold text-brand" onClick={more}>Try again</button></p>}
    <Sentinel onVisible={more} disabled={next === null || busy || !!err} />
  </>);
}
