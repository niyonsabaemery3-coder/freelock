'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, File, Folder, Grid3x3, Image as Img, Minus, Lock, MonitorPlay, Power, Trash2, X, Search, Settings, Square, LayoutGrid } from 'lucide-react';
import { AppIcon } from './AppList';
import Explorer from './Explorer';
import { api } from '../lib/store';

/* The desktop is drawn here in the browser, so it appears the moment Connect is pressed. Only data and the live screen come from the device. */
const WALL = 'radial-gradient(90% 120% at 50% 100%,#0a5cff,#5b9bff 45%,#cfe0ff)';
export default function RemoteDesktop({ dev, send, note, live, status, onClose, screen, controls }) {
  const phone = dev.type === 'phone', key = 'fl-wall-' + dev.devId;
  const [apps, setApps] = useState(null), [q, setQ] = useState(''), [start, setStart] = useState(false), [menu, setMenu] = useState(null);
  const [open, setOpen] = useState([]), [order, setOrder] = useState([]), [big, setBig] = useState({}), [pos, setPos] = useState({});
  const [desk, setDesk] = useState([]);
  const [solo, setSolo] = useState('');   // name of the one app being shown, '' = whole device
  const [own, setOwn] = useState(''), [real, setReal] = useState(''), [now, setNow] = useState(null), drag = useRef(null);

  useEffect(() => {   // every app of the device, refreshed so that changes there show up here
    let gone = false;
    const load = async () => {
      try {
        let all = [], next = 0;
        while (next !== null && !gone && all.length < 600) { const r = await api(`/devices/${dev.devId}/apps?offset=${next}&limit=48&q=`); all = all.concat(r.items); next = r.next; if (!gone) setApps(p => (p && p.length > all.length ? p : all)); }
        if (!gone) setApps(all);
      } catch { if (!gone) setApps(p => p || []); }
    };
    load(); const t = setInterval(load, 30000); return () => { gone = true; clearInterval(t); };
  }, [dev.devId]);
  useEffect(() => {   // the computer's own wallpaper
    if (!live || phone) return;
    const load = () => api(`/devices/${dev.devId}/fs`, { path: '~wallpaper', get: true }).then(r => r.data && setReal('data:image/jpeg;base64,' + r.data)).catch(() => {});
    load(); const t = setInterval(load, 15000); return () => clearInterval(t);
  }, [live, phone, dev.devId]);
  useEffect(() => {   // what is on the computer's own desktop
    if (!live || phone) return;
    const get = p => api(`/devices/${dev.devId}/fs`, { path: p }).then(r => r.items || []).catch(() => []);
    const load = () => Promise.all([get('~desktop'), get('~publicdesktop')]).then(([a, b]) => setDesk([...a, ...b].map(f => f.n.replace(/\.(lnk|url)$/i, '').toLowerCase())));
    load(); const t = setInterval(load, 15000); return () => clearInterval(t);
  }, [live, phone, dev.devId]);
  useEffect(() => { try { setOwn(localStorage.getItem(key) || ''); } catch {} }, [key]);
  useEffect(() => { const f = () => setNow(new Date()); f(); const t = setInterval(f, 10000); return () => clearInterval(t); }, []);

  const usedKey = 'fl-used-' + dev.devId;
  let used = {}; try { used = JSON.parse(localStorage.getItem(usedKey) || '{}'); } catch {}
  const toggleLock = async a => {
    setMenu(null);
    try { await api('/lock', { kind: 'apps', n: a.n, set: { [dev.devId]: !a.on } }); setApps(p => p.map(x => (x.n === a.n ? { ...x, on: !a.on } : x))); }
    catch (e) { window.alert(e.message); }
  };
  const front = id => setOrder(o => [...o.filter(x => x !== id), id]);
  const leaveSolo = () => { if (solo) { setSolo(''); send({ t: 'unfocus' }); } };
  const show = id => {
    // controlling a computer from a phone: go full screen and turn sideways (supported on Android browsers)
    if (id === 'screen' && !phone && window.matchMedia('(pointer: coarse) and (max-width: 767px)').matches) document.documentElement.requestFullscreen?.().then(() => window.screen.orientation?.lock('landscape')).catch(() => {});
    setOpen(o => (o.includes(id) ? o : [...o, id])); front(id); setStart(false); };
  const hide = id => setOrder(o => o.filter(x => x !== id));
  const close = id => { if (id === 'screen') leaveSolo(); setOpen(o => o.filter(x => x !== id)); hide(id); };
  const top = order[order.length - 1];
  const launch = a => {
    setStart(false); setMenu(null); show('screen');
    try { localStorage.setItem(usedKey, JSON.stringify({ ...used, [a.n]: (used[a.n] || 0) + 1 })); } catch {}
    if (!phone) setSolo(a.n);
    const go = () => send({ t: 'launch', n: a.n, p: a.p, solo: !phone });
    if (a.on) api(`/devices/${dev.devId}/allow`, { kind: 'apps', n: a.n, minutes: 10 }).catch(() => {}).then(go); else go();
  };
  const removeApp = a => { setMenu(null); if (window.confirm(`Uninstall ${a.n} from ${dev.name}?`)) { send({ t: 'uninstall', n: a.n, p: a.p }); show('screen'); } };
  const removeSelf = () => { if (window.confirm(`Uninstall FreeLock from ${dev.name}? Its locks stop and remote control ends.`)) { send({ t: 'uninstall_self' }); if (phone) show('screen'); } };
  const wallpaper = async e => {
    const file = e.target.files[0]; if (!file) return;
    const b = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(b.width, b.height)), c = document.createElement('canvas');
    c.width = b.width * k; c.height = b.height * k; c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.8); setOwn(url); try { localStorage.setItem(key, url); } catch {}
  };
  const reset = () => { setOwn(''); try { localStorage.removeItem(key); } catch {} };

  const icon = (a, light) => (
    <button key={a.n + a.p} title={a.n} onClick={() => launch(a)} onContextMenu={e => { e.preventDefault(); setMenu({ a, x: e.clientX, y: e.clientY }); }}
      className={'relative flex h-24 w-20 flex-col items-center gap-1 rounded-md p-1 text-xs hover:bg-white/20 ' + (light ? 'text-white [text-shadow:0_1px_3px_#000]' : '')}>
      <AppIcon app={a} size={44} />{a.on && <span aria-label="Locked" className="absolute left-2 top-0 rounded-full bg-blue-600 p-0.5 text-white"><Lock size={11} /></span>}<span className="line-clamp-2 w-full break-words text-center leading-tight">{a.n}</span>
    </button>);
  const tool = (label, I, fn, extra = '') => <button aria-label={label} title={label} onClick={fn} className={'grid h-11 w-11 shrink-0 place-items-center rounded-md hover:bg-soft ' + extra}><I size={22} /></button>;
  const win = (id, title, children) => {
    const alone = id === 'screen' && !!solo, z = order.indexOf(id), full = alone || phone || big[id], p = pos[id] || { x: 0, y: 0 };
    return (
      <section key={id} aria-label={title} onPointerDown={() => top !== id && front(id)} style={{ zIndex: 10 + z, transform: full ? undefined : `translate(${p.x}px,${p.y}px)` }}
        className={z < 0 ? 'hidden' : 'absolute flex flex-col overflow-hidden border border-line bg-surf text-ink shadow-2xl ' + (full ? 'inset-0' : 'inset-0 md:inset-auto md:left-[14%] md:top-6 md:h-[75%] md:w-[68%] md:resize md:rounded-lg')}>
        {alone ? (
          // Nothing but the app itself: no wallpaper, no icons, no taskbar behind it -- just a tiny floating
          // way back, which fades to a dot when untouched so it reads as "this app", not "a desktop".
          <button aria-label="Back" title="Back to the device" onClick={() => close(id)}
            className="absolute left-2 top-2 z-10 flex h-8 items-center gap-1 rounded-full bg-black/45 px-3 text-xs font-medium text-white opacity-40 backdrop-blur transition-opacity hover:opacity-100 focus:opacity-100">
            ‹ Back
          </button>
        ) : (
        <div className="flex h-9 shrink-0 touch-none select-none items-center pl-3"
          onDoubleClick={() => setBig(b => ({ ...b, [id]: !b[id] }))}
          onPointerDown={e => { if (full || e.target.closest('button') || window.innerWidth < 768) return; drag.current = { x: e.clientX - p.x, y: e.clientY - p.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={e => { const d = drag.current; if (d) setPos(o => ({ ...o, [id]: { x: e.clientX - d.x, y: Math.max(-24, e.clientY - d.y) } })); }} onPointerUp={() => { drag.current = null; }}>
          <b className="flex-1 truncate text-sm font-medium">{title}</b>
          <button aria-label={`Minimize ${title}`} className="h-9 w-11" onClick={() => hide(id)}><Minus size={16} className="mx-auto" /></button>
          {!phone && <button aria-label={`Maximize ${title}`} className="h-9 w-11" onClick={() => setBig(b => ({ ...b, [id]: !b[id] }))}><Square size={13} className="mx-auto" /></button>}
          <button aria-label={`Close ${title}`} className="h-9 w-11 hover:bg-red-600 hover:text-white" onClick={() => close(id)}><X size={16} className="mx-auto" /></button>
        </div>
        )}
        <div className={alone ? 'min-h-0 flex-1 overflow-auto bg-black' : 'min-h-0 flex-1 overflow-auto p-2'}>{children}</div>
      </section>);
  };
  const found = (apps || []).filter(a => a.n.toLowerCase().includes(q.trim().toLowerCase()));
  const wall = own || real;
  const onDesk = (apps || []).filter(a => desk.includes(a.n.toLowerCase()));
  const home = onDesk.length ? onDesk : [...(apps || [])].sort((x, y) => (used[y.n] || 0) - (used[x.n] || 0)).slice(0, 12);   // the rest are in Start

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-cover bg-center" style={{ backgroundImage: wall ? `url(${wall})` : WALL }} onClick={() => menu && setMenu(null)}>
      {(status || note) && <p role="status" className="absolute left-1/2 top-2 z-50 -translate-x-1/2 rounded-full bg-black/70 px-4 py-1 text-sm text-white">{status || note}</p>}
      <main className="relative min-h-0 flex-1">
        <div className={'flex h-full content-start p-2 ' + (phone ? 'flex-wrap justify-around overflow-y-auto pt-10' : 'flex-col flex-wrap gap-1 overflow-x-auto')}>
          {[['This PC', Folder, 'files'], ['Gallery', Img, 'gallery']].map(([t, I, id]) => <button key={id} onClick={() => show(id)} className="flex h-24 w-20 flex-col items-center gap-1 p-1 text-xs text-white [text-shadow:0_1px_3px_#000]"><I size={42} />{phone && id === 'files' ? 'Files' : t}</button>)}
          {apps === null ? <p className="p-4 text-sm text-white">Loading apps...</p> : home.map(a => icon(a, true))}
        </div>
        {open.includes('files') && win('files', 'File Explorer', <Explorer dev={dev} onScreen={() => show('screen')} />)}
        {open.includes('gallery') && win('gallery', 'Gallery', <Explorer dev={dev} gallery onScreen={() => show('screen')} />)}
        {open.includes('settings') && win('settings', 'Settings', <div className="space-y-4 p-2 text-sm">
          <div><b>Background</b><p className="text-muted">Changes here affect this remote view only, not the device.</p>
            <input type="file" accept="image/*" aria-label="Choose a background" onChange={wallpaper} className="mt-2 block" />
            <button onClick={reset} className="mt-2 rounded-md border border-line px-3 py-2">{real ? "Use the device's wallpaper" : 'Use the default'}</button></div>
          <div><b>Device</b><p className="text-muted">{dev.name}: {live ? 'connected' : status || 'connecting'}. {apps ? apps.length : 0} apps.</p></div>
          <a href="/lock/" className="block w-fit rounded-md border border-line px-3 py-2">Manage all locks</a>
          <button onClick={removeSelf} disabled={!live} className="rounded-md bg-red-600 px-3 py-2 text-white disabled:opacity-40">Uninstall FreeLock</button>
        </div>)}
        {win('screen', 'Device screen', <>{!live && <p className="p-6 text-center text-muted">{status || 'Starting the screen...'}</p>}{screen}{controls}</>)}
        {start && <div role="dialog" aria-label="Start" className="absolute inset-x-2 bottom-2 top-4 z-40 mx-auto flex max-w-xl flex-col rounded-xl border border-line bg-surf p-4 text-ink shadow-2xl md:top-auto md:h-[75%]">
          <input autoFocus type="search" value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => e.key === 'Enter' && found[0] && launch(found[0])} placeholder="Search apps" aria-label="Search apps" className="mb-3 w-full rounded-full border border-line bg-soft px-4 py-2" />
          <div className="flex min-h-0 flex-1 flex-wrap content-start justify-center gap-2 overflow-auto">{found.map(a => icon(a))}{!found.length && <p className="text-sm text-muted">No apps found</p>}</div>
          <div className="mt-2 flex justify-between border-t border-line pt-2">{tool('Settings', Settings, () => show('settings'))}{tool('Disconnect', Power, onClose)}</div>
        </div>}
        {menu && <div role="menu" className="fixed z-50 w-44 rounded-lg border border-line bg-surf p-1 text-sm text-ink shadow-xl" style={{ left: Math.min(menu.x, window.innerWidth - 184), top: Math.min(menu.y, window.innerHeight - 100) }}>
          <button role="menuitem" className="block w-full rounded p-2 text-left hover:bg-soft" onClick={() => launch(menu.a)}>Open</button>
          <button role="menuitem" className="block w-full rounded p-2 text-left hover:bg-soft" onClick={() => removeApp(menu.a)}>Uninstall</button>
          <button role="menuitem" className="block w-full rounded p-2 text-left hover:bg-soft" onClick={() => toggleLock(menu.a)}>{menu.a.on ? 'Unlock' : 'Lock'}</button>
        </div>}
      </main>
      <nav aria-label="Taskbar" className={(solo ? 'hidden ' : 'flex ') + "items-center gap-1 overflow-x-auto border-t border-line bg-surf px-2 py-0.5 text-ink"}>
        <div className="flex flex-1 items-center justify-center gap-1">
          {tool('Start', LayoutGrid, () => setStart(v => !v), 'text-blue-600')}
          {!phone && <button onClick={() => setStart(true)} className="hidden h-9 w-44 items-center gap-2 rounded-full border border-line bg-soft px-3 text-sm text-muted md:flex"><Search size={16} />Search</button>}
          {[['files', 'File Explorer', Folder], ['screen', 'Device screen', MonitorPlay], ['settings', 'Settings', Settings]].map(([id, t, I]) => <span key={id}>{tool(t, I, () => (top === id ? hide(id) : show(id)), 'border-b-2 ' + (top === id ? 'border-blue-600 bg-soft' : open.includes(id) ? 'border-line' : 'border-transparent'))}</span>)}
        </div>
        <span className={'h-2 w-2 shrink-0 rounded-full ' + (live ? 'bg-green-500' : 'bg-amber-500')} title={live ? 'Connected' : 'Not connected'} />
        {tool('Disconnect', Power, onClose)}
        <span className="shrink-0 text-right text-xs">{now && <>{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}<br />{now.toLocaleDateString()}</>}</span>
      </nav>
    </div>
  );
}
