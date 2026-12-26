'use client';
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, Download, File, Folder, HardDrive, Image as Img, Lock, LockOpen, Monitor, MoreHorizontal, RotateCw, Trash2, AppWindow, ExternalLink, FileArchive, FileCode, FileCog, FileSpreadsheet, FileText, FileType, Film, Music, Presentation, ClipboardPaste, Copy, FolderPlus, Pencil, Scissors } from 'lucide-react';
import { api } from '../lib/store';

const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg', pdf: 'application/pdf' };
const TEXT = 'txt md js jsx ts tsx py java kt c cpp h html css json xml csv php sh sql ini cfg log env bat'.split(' ');
const ext = n => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');
const size = s => (s > 1048576 ? (s / 1048576).toFixed(1) + ' MB' : Math.ceil(s / 1024) + ' KB');

/* one icon and colour for each kind of file */
const KINDS = [
  ['jpg jpeg png gif webp bmp heic svg', Img, 'text-sky-500'], ['mp4 mkv avi mov webm 3gp', Film, 'text-purple-500'], ['mp3 wav m4a aac ogg flac', Music, 'text-pink-500'],
  ['pdf', FileType, 'text-red-600'], ['doc docx rtf odt', FileText, 'text-blue-600'], ['xls xlsx csv ods', FileSpreadsheet, 'text-green-600'], ['ppt pptx odp', Presentation, 'text-orange-600'],
  ['zip rar 7z gz tar', FileArchive, 'text-amber-600'], ['js jsx ts tsx py java kt c cpp h html css json php sh sql xml', FileCode, 'text-teal-600'],
  ['exe msi apk bat cmd lnk', AppWindow, 'text-indigo-500'], ['dll sys ini env cfg log', FileCog, 'text-slate-500'], ['txt md', FileText, 'text-slate-500']
];
function TypeIcon({ name }) {
  const [, I, color] = KINDS.find(k => k[0].split(' ').includes(ext(name))) || [0, File, 'text-muted'];
  return <I size={20} className={color} />;
}

export default function Explorer({ dev, gallery, onScreen }) {
  const phone = dev.type === 'phone', start = gallery ? '~pictures' : '';
  const [hist, setHist] = useState({ list: [start], i: 0 }), [path, setPath] = useState(''), [items, setItems] = useState([]), [msg, setMsg] = useState('');
  const [q, setQ] = useState(''), [sort, setSort] = useState('n'), [menu, setMenu] = useState(null), [file, setFile] = useState(null), [tick, setTick] = useState(0), [locks, setLocks] = useState({});
  const want = hist.list[hist.i], fs = body => api(`/devices/${dev.devId}/fs`, body);
  useEffect(() => {
    let gone = false; setMsg('Loading...'); setItems([]); setQ('');
    fs({ path: want }).then(r => { if (gone) return; setItems(r.items || []); setPath(r.path || want); setMsg(r.err || ''); }).catch(e => !gone && setMsg(e.message));
    return () => { gone = true; };
  }, [want, tick, dev.devId]);
  const [side, setSide] = useState({ drives: [], folders: [], home: '' });
  useEffect(() => {   // the sidebar shows what this device really has
    const get = p => fs({ path: p }).catch(() => ({ items: [] }));
    Promise.all([get(''), phone ? null : get('~home')]).then(([root, home]) => {
      const dirs = r => (r?.items || []).filter(f => f.d && !f.n.startsWith('.') && f.n !== 'AppData').map(f => f.n);
      setSide(phone ? { drives: [], folders: dirs(root), home: root.path || '' } : { drives: dirs(root), folders: dirs(home), home: home.path === '~home' ? '' : home.path || '' });
    });
  }, [dev.devId]);
  const onDevice = async (f, run) => {
    setMsg(`Opening ${f.n} on ${dev.name}...`);
    try { const r = await fs({ path: child(f.n), run }); if (r.opened) { setMsg(''); onScreen?.(); } else setMsg(r.err || 'Update FreeLock on the computer to open files there'); }
    catch (e) { setMsg(e.message); }
  };
  useEffect(() => () => { if (file) URL.revokeObjectURL(file.url); }, [file]);

  const go = p => { setFile(null); setHist(h => ({ list: [...h.list.slice(0, h.i + 1), p], i: h.i + 1 })); };
  const sep = phone || path.startsWith('/') ? '/' : '\\';
  const child = n => (path ? path.replace(/[\\/]+$/, '') + sep + n : n);
  const up = () => { const p = path.replace(/[\\/]+$/, ''), i = p.lastIndexOf(sep); go(i <= 0 ? '' : p.slice(0, i) + (p[i - 1] === ':' ? sep : '')); };
  const fetchFile = async (n, save) => {
    setMsg(`Getting ${n}...`);
    try {
      const r = await fs({ path: child(n), get: true });
      if (typeof r.data !== 'string') { setMsg(r.err || 'Cannot open this file'); return; }
      const type = TYPES[ext(n)] || 'application/octet-stream', bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      let text = null;   // only real UTF-8 text is editable, so that saving cannot damage the file
      if (TEXT.includes(ext(n)) && bytes.length <= 60000) try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch {}
      setMsg('');
      if (!save) setFile({ n, type, url, path: child(n), text, crlf: !!text?.includes('\r\n') });
      else { const a = document.createElement('a'); a.href = url; a.download = n; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
    } catch (e) { setMsg(e.message); }
  };
  const saveText = async () => {
    const bytes = new TextEncoder().encode(file.crlf ? file.text.replace(/\r?\n/g, '\r\n') : file.text);
    if (bytes.length > 60000) { setMsg('This text is too large to save from here'); return; }
    setMsg('Saving...');
    try { const r = await fs({ path: file.path, put: btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')) }); setMsg(r.saved ? 'Saved on the device' : r.err || 'Saving needs the latest FreeLock on a computer'); }
    catch (e) { setMsg(e.message); }
  };
  const [clip, setClip] = useState(null);
  const run = async (body) => {
    setMsg('Working...');
    try { const r = await fs(body); if (r.done) { setTick(t => t + 1); return true; } setMsg(r.err || 'Update FreeLock on the computer'); }
    catch (e) { setMsg(e.message); }
    return false;
  };
  const newFolder = () => { const n = window.prompt('Name of the new folder'); if (n) run({ path, op: 'mkdir', to: n }); };
  const rename = f => { const n = window.prompt('New name', f.n); if (n && n !== f.n) run({ path: child(f.n), op: 'rename', to: n }); };
  const paste = async () => { if (await run({ path: clip.path, op: clip.cut ? 'move' : 'copy', to: path }) && clip.cut) setClip(null); };
  const open = f => (f.d ? go(child(f.n)) : fetchFile(f.n));
  const locked = p => locks[p] ?? (dev.policy?.folders || []).some(x => x.on && x.n.toLowerCase() === p.toLowerCase());
  const lock = async p => {
    const on = !locked(p);
    try { await api('/lock', { kind: 'folders', n: p, set: { [dev.devId]: on } }); setLocks(l => ({ ...l, [p]: on })); setMsg(on ? `Locked: ${p}` : `Unlocked: ${p}`); }
    catch (e) { setMsg(e.message); }
  };
  const remove = async f => {
    if (!window.confirm(`Move ${f.n} on ${dev.name} to the Recycle Bin?`)) return;
    try { const r = await fs({ path: child(f.n), del: true }); if (r.deleted) setTick(t => t + 1); else setMsg(r.err || 'Update FreeLock on the device to delete files'); }
    catch (e) { setMsg(e.message); }
  };
  const rows = items.filter(f => f.n.toLowerCase().includes(q.toLowerCase()) && (!gallery || f.d || /^(image|video)/.test(TYPES[ext(f.n)] || '')))
    .sort((a, b) => b.d - a.d || (sort === 'n' ? a.n.localeCompare(b.n) : (b[sort] || 0) - (a[sort] || 0)));
  const nav = (label, I, fn, off) => <button aria-label={label} title={label} onClick={fn} disabled={off} className="shrink-0 rounded p-2 hover:bg-soft disabled:opacity-30"><I size={17} /></button>;
  const item = (label, I, fn) => <button role="menuitem" key={label} onClick={() => { setMenu(null); fn(); }} className="flex w-full items-center gap-2 rounded p-2 text-left hover:bg-soft"><I size={15} />{label}</button>;
  const context = (e, f) => { e.preventDefault(); e.stopPropagation(); setMenu({ f, x: e.clientX, y: e.clientY }); };

  return (
    <div className="flex h-full flex-col text-sm" onClick={() => menu && setMenu(null)}>
      <div className="flex items-center gap-1">
        {nav('Back', ArrowLeft, () => { setFile(null); setHist(h => ({ ...h, i: h.i - 1 })); }, !hist.i)}
        {nav('Forward', ArrowRight, () => setHist(h => ({ ...h, i: h.i + 1 })), hist.i >= hist.list.length - 1)}
        {nav('Up', ArrowUp, up, !path)}
        {nav('Refresh', RotateCw, () => setTick(t => t + 1))}
        <div className="min-w-0 flex-1 truncate rounded bg-soft px-3 py-1.5">This {phone ? 'phone' : 'PC'}{path && ' > ' + path.split(/[\\/]+/).filter(Boolean).join(' > ')}</div>
        {!phone && path && nav('New folder', FolderPlus, newFolder)}
        {!phone && path && clip && nav(`Paste ${clip.name}`, ClipboardPaste, paste)}
        {path && nav(locked(path) ? 'Unlock this folder' : 'Lock this folder', locked(path) ? Lock : LockOpen, () => lock(path))}
      </div>
      <div className="my-1 flex gap-2 border-y border-line py-1">
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search this folder" aria-label="Search this folder" className="min-w-0 flex-1 rounded bg-soft px-3 py-1" />
        <select value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort by" className="rounded bg-soft px-2"><option value="n">Name</option><option value="m">Date</option><option value="s">Size</option></select>
      </div>
      {msg && <p role="status" className="py-1 text-center text-muted">{msg}</p>}
      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-44 shrink-0 overflow-auto border-r border-line pr-1 md:block">
          {item(phone ? 'This phone' : 'This PC', Monitor, () => go(''))}
          {side.home && side.folders.map(n => item(n, Folder, () => go(side.home.replace(/[\\/]+$/, '') + (phone || side.home.startsWith('/') ? '/' : '\\') + n)))}
          {side.drives.map(n => item(n, HardDrive, () => go(n)))}
        </aside>
        {file ? (
          <div className="flex-1 overflow-auto p-2 text-center">
            <button onClick={() => setFile(null)} className="mb-2 rounded border border-line px-3 py-1">Back to files</button>{' '}
            <a href={file.url} download={file.n} className="rounded bg-brand px-3 py-1.5 text-white">Download</a>
            {file.text !== null ? (<>
              <button onClick={saveText} className="ml-2 rounded bg-brand px-3 py-1.5 text-white">Save to device</button>
              <textarea value={file.text} onChange={e => setFile({ ...file, text: e.target.value })} spellCheck={false} aria-label={file.n} className="mt-2 h-[55dvh] w-full rounded border border-line bg-soft p-2 text-left font-mono text-xs" />
            </>) : file.type === 'application/pdf' ? <iframe src={file.url} title={file.n} className="mt-2 h-[60dvh] w-full" />
            : file.type === 'application/octet-stream' ? <p className="p-4 text-muted">This type cannot be shown in the browser. Download it, or use Open with.</p>
            : file.type.startsWith('image/') ? <img src={file.url} alt={file.n} className="mx-auto max-w-full" /> : file.type.startsWith('video/') ? <video src={file.url} controls className="mx-auto max-w-full" /> : <audio src={file.url} controls className="mx-auto" />}
          </div>
        ) : (
          <div className="flex-1 overflow-auto">
            {rows.map(f => (
              <div key={f.n} onContextMenu={e => context(e, f)} className="flex min-h-10 items-center gap-2 rounded px-2 hover:bg-soft">
                <button onClick={() => open(f)} className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left">
                  <span className="relative">{f.d ? <Folder size={18} className="fill-amber-300 text-amber-500" /> : <TypeIcon name={f.n} />}{f.d && locked(child(f.n)) && <Lock size={10} className="absolute -left-1 -top-1 text-blue-600" />}</span>
                  <span className="truncate">{f.n}</span>
                </button>
                <span className="hidden w-32 text-muted md:block">{f.m ? new Date(f.m * 1000).toLocaleDateString() : ''}</span>
                <span className="hidden w-24 text-muted md:block">{f.d ? 'File folder' : (ext(f.n).toUpperCase() || 'File')}</span>
                <span className="w-16 text-right text-muted">{f.d ? '' : size(f.s)}</span>
                <button aria-label={`Options for ${f.n}`} onClick={e => context(e, f)} className="p-2"><MoreHorizontal size={16} /></button>
              </div>))}
            {!rows.length && !msg && <p className="p-4 text-center text-muted">No items</p>}
          </div>
        )}
      </div>
      <p className="border-t border-line pt-1 text-xs text-muted">{rows.length} items</p>
      {menu && <div role="menu" className="fixed z-50 w-44 rounded-lg border border-line bg-surf p-1 shadow-xl" style={{ left: Math.min(menu.x, window.innerWidth - 184), top: Math.min(menu.y, window.innerHeight - 370) }}>
        {item('Open', Folder, () => open(menu.f))}
        {!phone && !menu.f.d && item('Open on device', ExternalLink, () => onDevice(menu.f, 'open'))}
        {!phone && !menu.f.d && item('Open with...', AppWindow, () => onDevice(menu.f, 'with'))}
        {!menu.f.d && item('Download', Download, () => fetchFile(menu.f.n, true))}
        {menu.f.d && item(locked(child(menu.f.n)) ? 'Unlock' : 'Lock', Lock, () => lock(child(menu.f.n)))}
        {!phone && path && item('Copy', Copy, () => setClip({ path: child(menu.f.n), name: menu.f.n }))}
        {!phone && path && item('Cut', Scissors, () => setClip({ path: child(menu.f.n), name: menu.f.n, cut: true }))}
        {!phone && path && item('Rename', Pencil, () => rename(menu.f))}
        {!phone && path && item('Delete', Trash2, () => remove(menu.f))}
      </div>}
    </div>
  );
}
