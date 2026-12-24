'use client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, File, Folder, Grid3x3, Image as Img, Minus, MonitorPlay, Power, Trash2, X } from 'lucide-react';
import LaunchPanel from './LaunchPanel';
import { api } from '../lib/store';

/* The desktop is drawn here in the browser, so it appears the moment Connect is pressed. Only data and the live screen come from the device. */
const WALL = {
  phone: 'linear-gradient(160deg,#1b2a4a,#3d5a80 55%,#98c1d9)',
  desktop: 'radial-gradient(120% 90% at 50% 110%,#4aa8ff,#1259c3 40%,#06153a 80%)'
};
const APPS = [['apps', 'Apps', Grid3x3], ['files', 'Files', Folder], ['gallery', 'Gallery', Img], ['screen', 'Screen', MonitorPlay]];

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
  const [open, setOpen] = useState([]), [top, setTop] = useState(''), [wall, setWall] = useState(''), [time, setTime] = useState(''), [at, setAt] = useState({ x: 0, y: 0 }), drag = useRef(null);
  useEffect(() => { try { setWall(localStorage.getItem(key) || ''); } catch {} }, [key]);
  useEffect(() => { const f = () => setTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })); f(); const t = setInterval(f, 15000); return () => clearInterval(t); }, []);
  const show = id => { setOpen(o => (o.includes(id) ? o : [...o, id])); setTop(id); setAt({ x: 0, y: 0 }); };
  const close = id => { setOpen(o => o.filter(x => x !== id)); setTop(''); };
  const launch = m => { send(m); if (m.t === 'launch' || m.t === 'uninstall') show('screen'); };
  const pick = async e => {
    const file = e.target.files[0]; if (!file) return;
    const b = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(b.width, b.height)), c = document.createElement('canvas');
    c.width = b.width * k; c.height = b.height * k; c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.8); setWall(url); try { localStorage.setItem(key, url); } catch {}
  };
  const win = id => (top === id ? `absolute inset-0 flex flex-col overflow-hidden bg-surf text-ink md:inset-x-[12%] md:inset-y-6 md:rounded-xl md:border md:border-line md:shadow-2xl` : 'hidden');
  const bar = (id, title) => (
    <div className="flex h-10 shrink-0 touch-none items-center gap-1 border-b border-line px-3 md:cursor-move"
      onPointerDown={e => { if (e.target.closest('button') || window.innerWidth < 768) return; drag.current = { x: e.clientX - at.x, y: e.clientY - at.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => drag.current && setAt({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })} onPointerUp={() => { drag.current = null; }}>
      <b className="flex-1 truncate text-sm">{title}</b>
      <button aria-label={`Minimize ${title}`} className="p-2" onClick={() => setTop('')}><Minus size={16} /></button>
      <button aria-label={`Close ${title}`} className="p-2" onClick={() => close(id)}><X size={16} /></button>
    </div>);
  const move = { transform: at.x || at.y ? `translate(${at.x}px,${at.y}px)` : undefined };
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-cover bg-center" style={{ backgroundImage: wall ? `url(${wall})` : WALL[phone ? 'phone' : 'desktop'] }}>
      <header className="flex items-center gap-2 bg-black/40 px-3 py-1 text-sm text-white">
        <span className={'h-2 w-2 rounded-full ' + (live ? 'bg-green-400' : 'bg-amber-400')} />
        <span role="status" className="min-w-0 flex-1 truncate">{dev.name}{status || note ? ': ' + (status || note) : ''}</span>
        <label className="cursor-pointer p-2" title="Change wallpaper"><Img size={16} /><input type="file" accept="image/*" className="sr-only" aria-label="Change wallpaper" onChange={pick} /></label>
        <span>{time}</span>
        <button disabled={!live} title="Uninstall FreeLock from this device" aria-label="Uninstall FreeLock from this device" className="p-2 disabled:opacity-40"
          onClick={() => { if (window.confirm(`Uninstall FreeLock from ${dev.name}? Its locks stop and you can no longer control it remotely.`)) { send({ t: 'uninstall_self' }); if (phone) show('screen'); } }}><Trash2 size={16} /></button>
        <button onClick={onClose} aria-label="Disconnect" className="p-2"><Power size={16} /></button>
      </header>
      <main className="relative min-h-0 flex-1">
        <div className={'flex p-3 ' + (phone ? 'flex-row flex-wrap content-end justify-center gap-4 h-full' : 'flex-col items-start gap-2')}>
          {APPS.map(([id, t, I]) => <button key={id} onClick={() => show(id)} className="flex w-20 flex-col items-center gap-1 rounded-lg p-2 text-xs text-white hover:bg-white/15"><span className="grid h-12 w-12 place-items-center rounded-2xl bg-white/90 text-blue-700"><I size={26} /></span>{t}</button>)}
        </div>
        {open.includes('apps') && <section className={win('apps')} style={move}>{bar('apps', 'Apps')}<div className="min-h-0 flex-1 overflow-auto p-3"><LaunchPanel dev={dev} send={launch} note={note} /></div></section>}
        {open.includes('files') && <section className={win('files')} style={move}>{bar('files', 'Files')}<div className="min-h-0 flex-1 overflow-auto p-2"><Files dev={dev} /></div></section>}
        {open.includes('gallery') && <section className={win('gallery')} style={move}>{bar('gallery', 'Gallery')}<div className="min-h-0 flex-1 overflow-auto p-2"><Files dev={dev} gallery /></div></section>}
        {/* always mounted: incoming frames are drawn even while this window is closed */}
        <section className={win('screen')} style={move}>{bar('screen', 'Screen')}<div className="min-h-0 flex-1 overflow-auto p-2">{!live && <p className="p-6 text-center text-sm text-muted">{status || 'Starting the screen...'}</p>}{screen}{controls}</div></section>
      </main>
      <nav aria-label="Taskbar" className={'flex justify-center gap-2 bg-black/55 p-1 text-white backdrop-blur ' + (phone ? 'mx-auto mb-2 rounded-2xl px-3' : '')}>
        {APPS.map(([id, t, I]) => <button key={id} aria-label={t} title={t} onClick={() => (top === id ? setTop('') : show(id))} className={'grid h-11 w-11 place-items-center rounded-lg border-b-2 ' + (top === id ? 'border-sky-400 bg-white/20' : open.includes(id) ? 'border-white/50' : 'border-transparent')}><I size={22} /></button>)}
      </nav>
    </div>
  );
}
