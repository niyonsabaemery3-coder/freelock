'use client';
import { useCallback, useEffect, useState } from 'react';
import { ArrowUp, Check, Clock, File, Folder, FolderOpen, LayoutGrid, Lock, LockOpen, Monitor, Smartphone } from 'lucide-react';
import Shell from '../../components/Shell';
import { Empty, Select, Sentinel, Skeleton, btn2, card, inp } from '../../components/ui';
import AppList from '../../components/AppList';
import { api, useWorkspace } from '../../lib/store';

const size = n => (n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : n > 1e3 ? Math.round(n / 1e3) + ' KB' : n + ' B');
const sep = p => (p.includes('\\') ? '\\' : '/');
const join = (p, n) => (!p ? n : p.replace(/[\\/]$/, '') + sep(p) + n);
const parent = p => { const s = sep(p), i = p.replace(/[\\/]$/, '').lastIndexOf(s); return i <= 0 ? (/^[A-Za-z]:/.test(p) && i < 0 ? '' : s === '/' && p.length > 1 ? '/' : '') : p.slice(0, i) || '/'; };

/* Everything on the devices of your account: apps and storage (files). Lock or open them from here. */
export default function Explore() {
  const w = useWorkspace(), { list } = w;
  const [id, setId] = useState(''), [tab, setTab] = useState('files'), [path, setPath] = useState(''), [items, setItems] = useState([]), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [q, setQ] = useState(''), [qd, setQd] = useState(''), [note, setNote] = useState(''), [shown, setShown] = useState(12);
  useEffect(() => { const t = setTimeout(() => setQd(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const dev = list.find(d => d.devId === id) || list[0], did = dev && dev.devId;

  const load = useCallback(async p => {
    if (!did) return; setBusy(true); setErr(''); setShown(12);
    try { const r = await api(`/devices/${did}/fs`, { path: p }); setItems(r.items || []); setPath(r.path || p); if (r.err) setErr(r.err); } catch (e) { setErr(e.message); setItems([]); }
    setBusy(false);
  }, [did]);
  useEffect(() => { setPath(''); setItems([]); setErr(''); if (did && dev.online && tab === 'files') load(''); }, [did, tab]); // eslint-disable-line

  const lockOf = (kind, n) => ((dev.policy || {})[kind] || []).find(x => x.n.toLowerCase() === n.toLowerCase());
  const setLock = async (kind, n, on) => { try { await api('/lock', { kind, n, set: { [did]: on } }); await w.refresh(); } catch (e) { setErr(e.message); } };
  const openFor = async (kind, n) => { setNote(''); try { await api(`/devices/${did}/allow`, { kind, n, minutes: 10 }); setNote(`${n}: open for 10 minutes`); } catch (e) { setErr(e.message); } };
  const more = useCallback(() => setShown(n => n + 20), []);   // the next rows appear only when the person scrolls to the end

  const LockBtns = ({ kind, n }) => { const l = lockOf(kind, n), on = l && l.on; return (
    <span className="flex shrink-0 gap-1">
      {on && dev.online && <button aria-label={`Open ${n} for 10 minutes`} title="Open for 10 minutes" className="rounded-lg p-2 text-brand hover:bg-soft" onClick={() => openFor(kind, n)}><Clock size={18} /></button>}
      <button aria-label={on ? `Unlock ${n}` : `Lock ${n}`} className="rounded-lg p-2 text-brand hover:bg-soft" onClick={() => setLock(kind, n, !on)}>{on ? <Lock size={18} /> : <LockOpen size={18} />}</button>
    </span>); };

  return (
    <Shell title="Explore" err={w.err || err}>
      {!list.length ? <Empty icon={FolderOpen} text="Add a device first (Devices tab)" /> : <>
        <div className="mb-2 flex gap-2">
          <Select label="Device" value={did} onChange={v => { setId(v); setNote(''); }} options={list.map(d => [d.devId, d.name + (d.online ? '' : ' (offline)')])} />
          <div role="group" aria-label="What to show" className="flex flex-1 rounded-xl border border-line bg-bg p-0.5">
            {[['files', 'Storage', Folder], ['apps', 'Apps', LayoutGrid]].map(([v, t, I]) => <button key={v} aria-pressed={tab === v} onClick={() => setTab(v)} className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold ${tab === v ? 'bg-brand text-white' : 'text-muted'}`}><I size={16} />{t}</button>)}</div>
        </div>
        {note && <p role="status" className="mb-2 rounded-xl bg-soft px-3 py-2 text-sm">{note}</p>}

        {tab === 'files' && (dev.online ? <>
          <div className="mb-2 flex items-center gap-2">
            <button className={btn2 + ' h-10 px-3'} disabled={!path || busy} onClick={() => load(parent(path))} aria-label="Up one folder"><ArrowUp size={18} /></button>
            <code className="min-w-0 flex-1 truncate rounded-xl border border-line px-3 py-2 text-sm">{path || (dev.type === 'phone' ? 'Phone storage' : 'This computer')}</code>
            {path && <LockBtns kind="folders" n={path} />}
          </div>
          {busy && !items.length ? <Skeleton rows={8} /> : items.length ? <><div className={card + ' divide-y divide-line'}>{items.slice(0, shown).map(f => (
            <div key={f.n} className="flex min-h-12 items-center gap-2 px-3">
              <button disabled={!f.d} onClick={() => load(join(path === '' && dev.type !== 'phone' ? '' : path, f.n))} className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left disabled:cursor-default">
                {f.d ? <Folder size={20} className="shrink-0 text-brand" /> : <File size={20} className="shrink-0 text-muted" />}
                <span className="min-w-0"><b className="block truncate font-medium">{f.n}</b>{!f.d && <small className="text-muted">{size(f.s)}</small>}</span></button>
              {f.d && <LockBtns kind="folders" n={join(path === '' && dev.type !== 'phone' ? '' : path, f.n)} />}
            </div>))}</div><Sentinel onVisible={more} disabled={shown >= items.length} />{shown < items.length && <div className="mt-2"><Skeleton rows={2} /></div>}</> : <Empty icon={FolderOpen} text={err ? 'Could not open this folder' : 'Empty folder'} />}
          {err && !busy && <>
            <button className={btn2 + ' mt-2 w-full'} onClick={() => load(path)}>Try again</button>
            <ol className="mt-2 list-decimal space-y-1 pl-7 text-xs text-muted"><li>Open FreeLock on {dev.name} and check that it has internet.</li><li>{dev.type === 'phone' ? 'On the phone, turn on "Storage access" for FreeLock and keep it allowed to run in the background.' : 'On the PC, if a folder is refused, close FreeLock and open it with "Run as administrator".'}</li><li>Press Try again. If it still fails, close FreeLock on the device, open it again and wait a minute.</li></ol></>}
        </> : <Empty icon={dev.type === 'phone' ? Smartphone : Monitor} text="This device is offline. Storage can be browsed when it is online." />)}

        {tab === 'apps' && <>
          <input className={inp + ' mb-2 h-10'} type="search" placeholder="Search apps" aria-label="Search apps" value={q} onChange={e => setQ(e.target.value)} />
          <AppList key={did} dev={dev} q={qd} onError={setErr} onChanged={w.refresh}
            extra={a => a.on && dev.online ? <button aria-label={`Open ${a.n} for 10 minutes`} title="Open for 10 minutes" className="mr-2 rounded-lg p-2 text-brand hover:bg-soft" onClick={() => openFor('apps', a.n)}><Clock size={18} /></button> : null} />
        </>}
        <p className="mt-3 px-1 text-xs text-muted">Lock icon = lock or unlock on this device. Clock = open it for 10 minutes without a code, then it locks again. Websites: use the Lock tab.</p>
      </>}
    </Shell>
  );
}
