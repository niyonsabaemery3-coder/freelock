'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutGrid, Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { Checkbox, Sentinel, Skeleton, btn, btn2, card } from './ui';
import { api } from '../lib/store';

const first = new Map();         // the first page of each list, kept in memory: coming back to the list shows it at once, then it is refreshed quietly
const FIRST = 8, MORE = 20;     // 8 apps at once, then 20 more each time the person scrolls to the end
const AGENT_V = 4;              // FreeLock versions older than this do not send real apps and icons

/* the real icon of the app, as the device sent it; the letter only shows if the device had no icon for it */
export function AppIcon({ app, size = 40 }) {
  const [bad, setBad] = useState(false);
  return app.i && !bad
    ? <img src={'data:image/png;base64,' + app.i} alt="" width={size} height={size} onError={() => setBad(true)} className="shrink-0 rounded-xl object-contain" style={{ width: size, height: size }} />
    : <span className="grid shrink-0 place-items-center rounded-xl bg-soft font-bold text-brand" style={{ width: size, height: size }}>{app.n.slice(0, 1).toUpperCase()}</span>;
}

/* What to show (and what the person should do) when there are no apps to list. */
function Help({ dev, info, waited, err, busy, onRetry, onScan }) {
  const I = dev.type === 'phone' ? Smartphone : Monitor;
  let title, steps = [], canScan = false;
  if (err) { title = err; steps = ['Check your internet connection.', 'Press Try again.', 'If it keeps happening, reload the page and log in again.']; }
  else if (!dev.online) {
    title = 'This device is offline';
    steps = [`Open FreeLock on ${dev.name} (on a PC it starts with Windows; on a phone open the FreeLock app).`, 'Check that the device has internet.', 'Wait a few seconds, then press Try again. Its apps will appear by themselves.'];
  } else if (info && info.ver < AGENT_V) {
    title = 'FreeLock on this device is an old version';
    steps = [`On ${dev.name}, open ${typeof location !== 'undefined' ? location.origin : ''}/download and install the newest FreeLock.`, 'Open it and wait about a minute.', 'Press Try again.'];
  } else if (info && info.err) {
    title = 'The device could not read its apps'; canScan = true;
    steps = [info.err, dev.type === 'phone' ? 'Open the FreeLock app on the phone and allow everything it asks for.' : 'Close FreeLock on the PC and open it again with "Run as administrator".', 'Then press Scan again.'];
  } else {
    title = waited < 6 ? 'The device is reading its apps...' : 'Still waiting for the apps'; canScan = true;
    steps = waited < 6 ? ['The first time this can take 1 to 2 minutes. They will appear by themselves.'] : ['Make sure FreeLock is open on the device and it has internet.', 'Press Scan again. If nothing comes, close FreeLock on the device and open it again.'];
  }
  return (
    <div className="py-8 text-center">
      <I className="mx-auto mb-2 text-brand" size={36} />
      <b className="block px-4 text-ink">{title}</b>
      {steps.length > 0 && <ol className="mx-auto mt-3 max-w-sm list-decimal space-y-1 pl-9 pr-4 text-left text-sm text-muted">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
      <div className="mx-auto mt-4 flex max-w-sm gap-2 px-4">
        <button className={btn2 + ' flex-1'} onClick={onRetry} disabled={busy}><RefreshCw size={16} className={busy ? 'animate-spin' : ''} />Try again</button>
        {canScan && dev.online && <button className={btn + ' flex-1'} onClick={onScan}>Scan again</button>}
      </div>
    </div>);
}

/* The apps installed on one device, paged by the server. Tick = locked on that device. */
export default function AppList({ dev, q = '', show = 'all', extra, onError, onChanged }) {
  const [items, setItems] = useState([]), [next, setNext] = useState(null), [total, setTotal] = useState(0), [busy, setBusy] = useState(true), [err, setErr] = useState(''), [info, setInfo] = useState(null), [waited, setWaited] = useState(0);
  const run = useRef(0), did = dev.devId, tries = useRef(0);

  const fetchPage = useCallback(async (offset, limit, fresh) => {
    const id = fresh ? ++run.current : run.current, ck = `${did}|${show}|${q}`;
    if (fresh && first.has(ck)) { const c = first.get(ck); setItems(c.items); setNext(c.next); setTotal(c.total); }
    setBusy(!(fresh && first.has(ck)));
    try {
      const r = await api(`/devices/${did}/apps?offset=${offset}&limit=${limit}&show=${show}&q=${encodeURIComponent(q)}`);
      if (id !== run.current) return;            // an older answer (the person typed or changed device meanwhile)
      setItems(p => (fresh ? r.items : [...p, ...r.items])); setNext(r.next); setTotal(r.total); setInfo(r.state); setErr('');
      if (fresh && r.items.length) first.set(ck, r);
    } catch (e) { if (id === run.current) setErr(e.message); }
    if (id === run.current) setBusy(false);
  }, [did, q, show]);

  useEffect(() => { tries.current = 0; setWaited(0); if (!first.has(`${did}|${show}|${q}`)) { setItems([]); setNext(null); } fetchPage(0, FIRST, true); }, [fetchPage]); // eslint-disable-line
  const more = useCallback(() => { if (next !== null && !busy) fetchPage(next, MORE, false); }, [next, busy, fetchPage]);

  /* no apps yet while the device is online: ask again every 4 seconds for a while (the device is still reading them) */
  const empty = !items.length && !q && show === 'all';
  useEffect(() => {
    if (!empty || !dev.online || err) return;
    const t = setInterval(() => { if (document.hidden) return; setWaited(w => w + 1); fetchPage(0, FIRST, true); }, 4000);
    return () => clearInterval(t);
  }, [empty, dev.online, err, fetchPage]);

  /* the icons arrive after the names: ask for the ones still missing until they are all here */
  const missing = items.filter(a => !a.i).map(a => a.n).slice(0, 40).join('\n');
  useEffect(() => {
    if (!missing || !dev.online || tries.current >= 25) return;
    const t = setTimeout(async () => {
      tries.current++;
      try { const r = await api(`/devices/${did}/icons`, { names: missing.split('\n') }); setItems(p => p.map(a => (!a.i && r.map[a.n] ? { ...a, i: r.map[a.n] } : a))); first.clear(); } catch {}
    }, 3000);
    return () => clearTimeout(t);
  }, [missing, did, dev.online, items.length]);

  const toggle = async a => {
    const on = !a.on, put = v => { setItems(p => p.map(x => (x.n === a.n && x.p === a.p ? { ...x, on: v } : x))); first.clear(); };
    put(on);
    try { await api('/lock', { kind: 'apps', n: a.n, p: a.p, set: { [did]: on } }); onChanged && onChanged(); }
    catch (e) { put(!on); onError && onError(e.message); }
  };
  const scan = async () => { try { await api(`/devices/${did}/rescan`, {}); setWaited(0); tries.current = 0; setTimeout(() => fetchPage(0, FIRST, true), 1500); } catch (e) { setErr(e.message); } };

  if (!items.length && busy) return <Skeleton rows={FIRST} />;
  if (!items.length) {
    if (q || show === 'locked') return <p className="py-10 text-center font-bold">{err || 'No results'}</p>;
    return <Help dev={dev} info={info} waited={waited} err={err} busy={busy} onRetry={() => { setWaited(0); fetchPage(0, FIRST, true); }} onScan={scan} />;
  }
  return (<>
    <p className="mb-1.5 px-1 text-sm text-muted">{total} app{total === 1 ? '' : 's'}{dev.online ? '' : ' · offline: changes apply when it connects'}</p>
    {info && info.err && <p role="status" className="mb-2 rounded-xl bg-soft px-3 py-2 text-sm">{info.err}</p>}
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
