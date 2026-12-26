'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, File, Folder, Grid3x3, Image as Img, Minus, MonitorPlay, Power, Trash2, X, Search, Settings, Square, LayoutGrid } from 'lucide-react';
import { AppIcon } from './AppList';
import { api } from '../lib/store';

/* The desktop is drawn here in the browser, so it appears the moment Connect is pressed. Only data and the live screen come from the device. */
const WALL = 'radial-gradient(90% 120% at 50% 100%,#0a5cff,#5b9bff 45%,#cfe0ff)';
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg' };

function Files({ dev, gallery }) {
  const [file, setFile] = useState(null), [path, setPath] = useState(''), [items, setItems] = useState([]), [msg, setMsg] = useState('Loading...');
  const load = async p => {
    setMsg('Loading...');
    try { const r = await api(`/devices/${dev.devId}/fs`, { path: p }); setItems(r.items || []); setPath(r.path || p); setMsg(r.err || (r.items?.length ? '' : 'This folder is empty')); }
    catch (e) { setItems([]); setMsg(e.message); }
  };
  useEffect(() => { load(gallery ? '~pictures' : ''); }, [dev.devId]);
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);
  const view = async n => {
    setMsg(`Getting ${n}...`);
    try {
      const r = await api(`/devices/${dev.devId}/fs`, { path: child(n), get: true });
      if (typeof r.data !== 'string') { setMsg(r.err || 'Update FreeLock on the device to open files'); return; }
      const type = TYPES[n.split('.').pop().toLowerCase()] || 'application/octet-stream';
      setFile({ n, type, url: URL.createObjectURL(new Blob([Uint8Array.from(atob(r.data), c => c.charCodeAt(0))], { type })) }); setMsg('');
    } catch (e) { setMsg(e.message); }
  };
  const shown = gallery ? items.filter(f => f.d || /\.(jpe?g|png|gif|webp|mp4)$/i.test(f.n)) : items;
  if (file) return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex w-full items-center gap-3 text-sm">
        <button onClick={() => setFile(null)} className="rounded-lg border border-line px-3 py-2">Back</button>
        <span className="min-w-0 flex-1 truncate">{file.n}</span>
        <a href={file.url} download={file.n} className="rounded-lg bg-brand px-3 py-2 font-semibold text-white">Download</a>
      </div>
      {file.type.startsWith('image/') ? <img src={file.url} alt={file.n} className="max-h-[60dvh] max-w-full" /> : file.type.startsWith('video/') ? <video src={file.url} controls className="max-h-[60dvh] max-w-full" /> : file.type.startsWith('audio/') ? <audio src={file.url} controls /> : null}
    </div>);
  const sep = dev.type === 'phone' || path.startsWith('/') ? '/' : '\\';
  const child = n => (path ? path.replace(/[\\/]+$/, '') + sep + n : n);
  const up = () => { const p = path.replace(/[\\/]+$/, ''), i = p.lastIndexOf(sep); load(i <= 0 ? '' : p.slice(0, i) + (p[i - 1] === ':' ? sep : '')); };
  return (<>
    <div className="mb-2 flex items-center gap-2"><button onClick={up} disabled={!path} aria-label="Up one folder" className="rounded-lg p-2 disabled:opacity-40"><ArrowUp size={18} /></button><span className="truncate text-sm text-muted">{path || 'This device'}</span></div>
    {msg && <p role="status" className="p-3 text-center text-sm text-muted">{msg}</p>}
    {shown.map(f => (
      <button key={f.n} onClick={() => (f.d ? load(child(f.n)) : view(f.n))} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-soft">
        {f.d ? <Folder size={20} className="text-brand" /> : /\.(jpe?g|png|gif|webp|mp4)$/i.test(f.n) ? <Img size={20} /> : <File size={20} />}
        <span className="min-w-0 flex-1 truncate text-sm">{f.n}</span>
        {!f.d && <span className="text-xs text-muted">{f.s > 1048576 ? (f.s / 1048576).toFixed(1) + ' MB' : Math.ceil(f.s / 1024) + ' KB'}</span>}
      </button>))}
  </>);
}

export default function RemoteDesktop({ dev, send, note, live, status, onClose, screen, controls }) {
  const phone = dev.type === 'phone', key = 'fl-wall-' + dev.devId;
  const [apps, setApps] = useState(null), [q, setQ] = useState(''), [start, setStart] = useState(false), [menu, setMenu] = useState(null);
  const [open, setOpen] = useState([]), [order, setOrder] = useState([]), [big, setBig] = useState({}), [pos, setPos] = useState({});
  const [desk, setDesk] = useState([]);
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

  const front = id => setOrder(o => [...o.filter(x => x !== id), id]);
  const show = id => {
    // controlling a computer from a phone: go full screen and turn sideways (supported on Android browsers)
    if (id === 'screen' && !phone && window.matchMedia('(pointer: coarse) and (max-width: 767px)').matches) document.documentElement.requestFullscreen?.().then(() => window.screen.orientation?.lock('landscape')).catch(() => {});
    setOpen(o => (o.includes(id) ? o : [...o, id])); front(id); setStart(false); };
  const hide = id => setOrder(o => o.filter(x => x !== id));
  const close = id => { setOpen(o => o.filter(x => x !== id)); hide(id); };
  const top = order[order.length - 1];
  const launch = a => {
    setStart(false); setMenu(null); show('screen');
    const go = () => send({ t: 'launch', n: a.n, p: a.p });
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
      className={'flex h-24 w-20 flex-col items-center gap-1 rounded-md p-1 text-xs hover:bg-white/20 ' + (light ? 'text-white [text-shadow:0_1px_3px_#000]' : '')}>
      <AppIcon app={a} size={44} /><span className="line-clamp-2 w-full break-words text-center leading-tight">{a.n}</span>
    </button>);
  const tool = (label, I, fn, extra = '') => <button aria-label={label} title={label} onClick={fn} className={'grid h-11 w-11 shrink-0 place-items-center rounded-md hover:bg-soft ' + extra}><I size={22} /></button>;
  const win = (id, title, children) => {
    const z = order.indexOf(id), full = phone || big[id], p = pos[id] || { x: 0, y: 0 };
    return (
      <section key={id} aria-label={title} onPointerDown={() => top !== id && front(id)} style={{ zIndex: 10 + z, transform: full ? undefined : `translate(${p.x}px,${p.y}px)` }}
        className={z < 0 ? 'hidden' : 'absolute flex flex-col overflow-hidden border border-line bg-surf text-ink shadow-2xl ' + (full ? 'inset-0' : 'inset-0 md:inset-auto md:left-[14%] md:top-6 md:h-[75%] md:w-[68%] md:resize md:rounded-lg')}>
        <div className="flex h-9 shrink-0 touch-none select-none items-center pl-3"
          onDoubleClick={() => setBig(b => ({ ...b, [id]: !b[id] }))}
          onPointerDown={e => { if (full || e.target.closest('button') || window.innerWidth < 768) return; drag.current = { x: e.clientX - p.x, y: e.clientY - p.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={e => { const d = drag.current; if (d) setPos(o => ({ ...o, [id]: { x: e.clientX - d.x, y: Math.max(-24, e.clientY - d.y) } })); }} onPointerUp={() => { drag.current = null; }}>
          <b className="flex-1 truncate text-sm font-medium">{title}</b>
          <button aria-label={`Minimize ${title}`} className="h-9 w-11" onClick={() => hide(id)}><Minus size={16} className="mx-auto" /></button>
          {!phone && <button aria-label={`Maximize ${title}`} className="h-9 w-11" onClick={() => setBig(b => ({ ...b, [id]: !b[id] }))}><Square size={13} className="mx-auto" /></button>}
          <button aria-label={`Close ${title}`} className="h-9 w-11 hover:bg-red-600 hover:text-white" onClick={() => close(id)}><X size={16} className="mx-auto" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">{children}</div>
      </section>);
  };
  const found = (apps || []).filter(a => a.n.toLowerCase().includes(q.trim().toLowerCase()));
  const wall = own || real;
  const onDesk = (apps || []).filter(a => desk.includes(a.n.toLowerCase()));
  const home = onDesk.length ? onDesk : (apps || []).slice(0, 12);   // the rest are in Start

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-cover bg-center" style={{ backgroundImage: wall ? `url(${wall})` : WALL }} onClick={() => menu && setMenu(null)}>
      {(status || note) && <p role="status" className="absolute left-1/2 top-2 z-50 -translate-x-1/2 rounded-full bg-black/70 px-4 py-1 text-sm text-white">{status || note}</p>}
      <main className="relative min-h-0 flex-1">
        <div className={'flex h-full content-start p-2 ' + (phone ? 'flex-wrap justify-around overflow-y-auto pt-10' : 'flex-col flex-wrap gap-1 overflow-x-auto')}>
          {[['This PC', Folder, 'files'], ['Gallery', Img, 'gallery']].map(([t, I, id]) => <button key={id} onClick={() => show(id)} className="flex h-24 w-20 flex-col items-center gap-1 p-1 text-xs text-white [text-shadow:0_1px_3px_#000]"><I size={42} />{phone && id === 'files' ? 'Files' : t}</button>)}
          {apps === null ? <p className="p-4 text-sm text-white">Loading apps...</p> : home.map(a => icon(a, true))}
        </div>
        {open.includes('files') && win('files', 'File Explorer', <Files dev={dev} />)}
        {open.includes('gallery') && win('gallery', 'Gallery', <Files dev={dev} gallery />)}
        {open.includes('settings') && win('settings', 'Settings', <div className="space-y-4 p-2 text-sm">
          <div><b>Background</b><p className="text-muted">Changes here affect this remote view only, not the device.</p>
            <input type="file" accept="image/*" aria-label="Choose a background" onChange={wallpaper} className="mt-2 block" />
            <button onClick={reset} className="mt-2 rounded-md border border-line px-3 py-2">{real ? "Use the device's wallpaper" : 'Use the default'}</button></div>
          <div><b>Device</b><p className="text-muted">{dev.name}: {live ? 'connected' : status || 'connecting'}. {apps ? apps.length : 0} apps.</p></div>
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
        </div>}
      </main>
      <nav aria-label="Taskbar" className="flex items-center gap-1 overflow-x-auto border-t border-line bg-surf px-2 py-0.5 text-ink">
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
