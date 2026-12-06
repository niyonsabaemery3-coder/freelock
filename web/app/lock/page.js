'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Clock, Folder, Layers, Globe, LayoutGrid, Lock, LockOpen, Monitor, Plus, Search, Smartphone, Trash2 } from 'lucide-react';
import Shell from '../../components/Shell';
import AppList, { AppIcon } from '../../components/AppList';
import { Empty, Select, Sheet, Switch, btn, btn2, card, inp } from '../../components/ui';
import { api, useWorkspace } from '../../lib/store';

const TABS = [['apps', 'Apps', LayoutGrid, ''], ['folders', 'Folders', Folder, 'Paste a folder path, e.g. C:\\Users\\Me\\Private'], ['sites', 'Websites', Globe, 'example.com']];
/* a website: just the domain. A folder: the pasted path, without the quotes of "Copy as path" and without a closing slash (C:\ stays) */
const norm = (tab, v) => { v = v.trim(); return tab === 'sites' ? v.toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] : tab === 'folders' ? v.replace(/^["']+|["']+$/g, '').trim().replace(/([^:])[\\/]+$/, '$1') : v; };
const isPath = n => /[\\/]/.test(n);
const lastPart = n => (isPath(n) ? n.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || n : n);
const lc = x => String(x).toLowerCase();

export default function LockPage() {
  const w = useWorkspace(), { list } = w;
  const [tab, setTab] = useState('apps'), [flt, setFlt] = useState('all'), [q, setQ] = useState(''), [txt, setTxt] = useState(''), [msg, setMsg] = useState(''), [inv, setInv] = useState({}), [open, setOpen] = useState(null), [appDev, setAppDev] = useState(''), [qd, setQd] = useState('');
  useEffect(() => { const t = setTimeout(() => setQd(q.trim()), 250); return () => clearTimeout(t); }, [q]);     // search the server 1/4 s after the person stops typing
  const dev = list.find(d => d.devId === appDev) || list.find(d => d.devId === w.sel[0]) || list[0];
  const loadInv = useCallback(() => api('/inventory').then(setInv).catch(() => {}), []);
  useEffect(() => { loadInv(); const t = setInterval(() => { if (!document.hidden) loadInv(); }, 60000); return () => clearInterval(t); }, [loadInv]);

  /* one row per app / folder / website seen on ANY device of the account; each row knows which devices have it and where it is locked */
  const items = useMemo(() => {
    if (tab === 'apps') return [];
    const m = new Map(), touch = (n, p) => { const k = lc(n); if (!m.has(k)) m.set(k, { n, p: p || '', has: new Set(), on: new Set() }); return m.get(k); };
    list.forEach(d => {
      const iv = inv[d.devId] || {};
            if (tab === 'folders') (iv.folders || []).forEach(f => touch(f).has.add(d.devId));
      ((d.policy || {})[tab] || []).forEach(x => { const e = touch(x.n); e.has.add(d.devId); if (x.on) e.on.add(d.devId); });
    });
    (w.global[tab] || []).forEach(x => { const e = touch(x.n); e.all = true; list.forEach(d => { e.has.add(d.devId); if (x.on) e.on.add(d.devId); }); });
    return [...m.values()].sort((a, b) => (b.on.size > 0) - (a.on.size > 0) || a.n.localeCompare(b.n));
  }, [list, inv, tab, w.global]);
  const shown = items.filter(i => lc(i.n).includes(lc(q.trim())) && (flt === 'all' || (flt === 'locked' ? i.on.size > 0 : i.on.size === 0)));

  const send = async (item, set, all) => { setMsg(''); try { await api('/lock', { kind: tab, n: item.n, p: item.p, set, ...(all !== undefined ? { all } : {}) }); await w.refresh(); } catch (e) { setMsg(e.message); } };
  /* an app row: the small button opens the same device chooser, so one app (e.g. WhatsApp) can be locked on several devices or on all of them at once */
  const appMore = a => {
    const on = new Set(list.filter(d => ((d.policy || {}).apps || []).some(x => x.on && lc(x.n) === lc(a.n))).map(d => d.devId)), g = (w.global.apps || []).some(x => lc(x.n) === lc(a.n) && x.on);
    return <button onClick={() => setOpen({ n: a.n, p: a.p, has: new Set(list.map(d => d.devId)), on, pre: on, fresh: true, all: g })} aria-label={`Choose devices for ${a.n}`} className="mr-2 grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft text-brand"><Layers size={18} /></button>;
  };
  const add = () => {
    const n = norm(tab, txt); if (!n) return;
    if (tab === 'sites' && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(n)) return setMsg('Enter a valid domain, e.g. example.com');
    setTxt(''); setOpen({ n, p: '', has: new Set(), on: new Set(), fresh: true });
  };

  return (
    <Shell title="Lock" err={w.err || msg}>
      {!list.length ? <Empty icon={Lock} text="Add a device first (Devices tab)" /> : <>
        <div className="mb-2 flex gap-2">
          <div role="group" aria-label="Lock type" className="flex flex-1 rounded-xl border border-line bg-bg p-0.5">
            {TABS.map(([id, t, I]) => <button key={id} aria-pressed={tab === id} onClick={() => { setTab(id); if (id === 'apps' && flt === 'unlocked') setFlt('all'); }} className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold ${tab === id ? 'bg-brand text-white' : 'text-muted'}`}><I size={16} className="hidden sm:block" />{t}</button>)}</div>
          <Select label="Show" value={flt} onChange={setFlt} options={tab === 'apps' ? [['all', 'All'], ['locked', 'Locked']] : [['all', 'All'], ['locked', 'Locked'], ['unlocked', 'Unlocked']]} />
        </div>
        <div className="relative mb-2"><Search size={18} className="absolute left-3 top-3 text-muted" />
          <input className={inp + ' h-10 pl-10'} type="search" placeholder={`Search ${tab}`} aria-label={`Search ${tab}`} value={q} onChange={e => setQ(e.target.value)} /></div>
        {tab === 'apps' ? <>
          {list.length > 1 && <div className="mb-2"><Select label="Device" value={dev.devId} onChange={setAppDev} options={list.map(d => [d.devId, d.name + (d.online ? '' : ' (offline)')])} /></div>}
          <AppList key={dev.devId} dev={dev} q={qd} show={flt === 'locked' ? 'locked' : 'all'} onError={setMsg} onChanged={w.refresh} extra={appMore} />
          <p className="mt-3 px-1 text-xs text-muted">These are the apps installed on the device. Tick an app to lock it: whoever opens it is asked for the lock code you set in Settings. Changes reach online devices instantly.</p>
        </> : <>
        <form className="mb-3 flex gap-2" onSubmit={e => { e.preventDefault(); add(); }}>
          <input className={inp + ' h-10'} placeholder={TABS.find(t => t[0] === tab)[3]} aria-label="Add to list" value={txt} onChange={e => setTxt(e.target.value)} autoCapitalize="off" />
          <button className={btn + ' h-10 px-3'} disabled={!txt.trim()} aria-label="Add"><Plus size={18} /></button></form>

        <p className="mb-1.5 px-1 text-sm text-muted">{items.length} {tab} · {items.filter(i => i.on.size).length} locked · tap one to choose the devices</p>
        {shown.length ? <div className={card + ' divide-y divide-line'}>{shown.map(i => (
          <button key={lc(i.n)} onClick={() => setOpen(i)} className="flex min-h-14 w-full items-center gap-3 px-3 text-left">
            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${i.on.size ? 'bg-brand text-white' : 'bg-soft text-brand'}`}>{i.on.size ? <Lock size={18} /> : <LockOpen size={18} />}</span>
            <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{tab === 'folders' ? lastPart(i.n) : i.n}</b>
              {tab === 'folders' && isPath(i.n) && <small className="block truncate text-muted">{i.n}</small>}
              <small className="text-muted">{i.on.size ? `Locked on ${i.on.size} of ${i.has.size} device${i.has.size === 1 ? '' : 's'}` : `On ${i.has.size} device${i.has.size === 1 ? '' : 's'} · not locked`}</small></span>
          </button>))}</div> : <Empty icon={Search} text={items.length ? 'No results' : `No ${tab} yet`} />}
        {tab === 'folders' && <p className="mt-3 rounded-xl bg-soft px-3 py-2 text-xs">On a computer: in File Explorer click the address bar, copy the path, paste it above and press +. Anyone who then opens that folder in File Explorer is asked for the lock code first (or for Windows Hello, if you turned on fingerprint in Settings and the PC supports it). Folder names without a path (e.g. Documents) mean that folder in the user's home folder.</p>}
        <p className="mt-3 px-1 text-xs text-muted">People who open a locked folder or website are asked for the lock code you set in Settings. Changes reach online devices instantly.</p>
        </>}
      </>}
      {open && <ItemSheet w={w} item={open} tab={tab} onClose={() => setOpen(null)} onSave={send} />}
    </Shell>
  );
}

/* the list of devices that have this app/folder: choose which ones lock it, then Apply */
function ItemSheet({ w, item, tab, onClose, onSave }) {
  const cand = w.list.filter(d => item.has.has(d.devId) || item.fresh);
  const [pick, setPick] = useState(() => new Set(item.pre || (item.fresh ? w.sel : [...item.on])));
  const flip = id => setPick(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const [everyone, setEveryone] = useState(!!item.all);
  const apply = async () => {
    if (everyone) { await onSave(item, {}, true); return onClose(); }      // one rule for every device, now and in the future
    const set = {}; cand.forEach(d => { const was = item.on.has(d.devId), now = pick.has(d.devId); if (was !== now || (item.fresh && now)) set[d.devId] = now; });
    if (item.all) await onSave(item, set, null);                            // it was an all-devices rule: turn that off, then lock only the chosen ones
    else if (!Object.keys(set).length) return onClose();
    else await onSave(item, set);
    if (item.all) { const s2 = {}; cand.forEach(d => { if (pick.has(d.devId)) s2[d.devId] = true; }); if (Object.keys(s2).length) await onSave(item, s2); }
    onClose();
  };
  const [opened, setOpened] = useState(''), [oerr, setOerr] = useState('');
  const openFor = async (d, minutes) => { setOerr(''); try { await api(`/devices/${d.devId}/allow`, { kind: tab, n: item.n, minutes }); setOpened(d.devId + minutes); } catch (e) { setOerr(e.message); } };
  const remove = async () => { const set = {}; w.list.forEach(d => { set[d.devId] = null; }); await onSave(item, set, item.all ? null : undefined); onClose(); };
  return (
    <Sheet title={item.n} onClose={onClose}>
      <p className="mb-2 text-sm text-muted">Choose the devices where <b>{item.n}</b> must be locked.{tab === 'sites' && ' Anyone who opens it in a browser sees "This website has been closed".'}</p>
      <div className="mb-3 flex items-start gap-3 rounded-2xl border border-line p-3">
        <span className="min-w-0 flex-1"><b className="block text-sm">Every device, now and in the future</b><small className="text-muted">New phones and computers that join your account get this lock by themselves.</small></span>
        <Switch on={everyone} onChange={() => setEveryone(!everyone)} label="Lock on every device" /></div>
      <div className={`mb-3 flex gap-2 ${everyone ? 'pointer-events-none opacity-40' : ''}`}>
        <button className={btn2 + ' h-9 flex-1 text-sm'} onClick={() => setPick(new Set(cand.map(d => d.devId)))}>All</button>
        <button className={btn2 + ' h-9 flex-1 text-sm'} onClick={() => setPick(new Set())}>None</button></div>
      <div className={card + ' mb-3 divide-y divide-line'}>
        {cand.map(d => { const on = pick.has(d.devId); return (
          <button key={d.devId} aria-pressed={on} onClick={() => flip(d.devId)} className="flex min-h-14 w-full items-center gap-3 px-3 text-left">
            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${on ? 'bg-brand text-white' : 'bg-soft text-brand'}`}>{on ? <Check size={20} /> : d.type === 'phone' ? <Smartphone size={20} /> : <Monitor size={20} />}</span>
            <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{d.name}</b><small className="text-muted">{d.online ? 'Online' : 'Offline: applies when it connects'}</small>{tab === 'sites' && <Browsers devId={d.devId} />}</span>
            <Lock size={18} className={on ? 'text-brand' : 'text-muted opacity-40'} /></button>); })}
        {!cand.length && <p className="p-3 text-sm text-muted">No device has this yet.</p>}
      </div>
      {!item.fresh && item.on.size > 0 && <div className="mb-3 rounded-2xl border border-line p-3">
        <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><Clock size={16} className="text-brand" />Open it for yourself (no code asked)</p>
        {cand.filter(d => item.on.has(d.devId) && d.online).map(d => (
          <div key={d.devId} className="mb-1.5 flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-sm">{d.name}</span>
            {[10, 60].map(m => <button key={m} onClick={() => openFor(d, m)} className={btn2 + ' h-9 px-3 text-sm'}>{opened === d.devId + m ? <Check size={16} /> : m === 60 ? '1 hour' : '10 min'}</button>)}</div>))}
        {!cand.some(d => item.on.has(d.devId) && d.online) && <p className="text-sm text-muted">The devices that lock it are offline.</p>}
        {oerr && <p role="alert" className="mt-1 text-sm text-danger">{oerr}</p>}
        <p className="mt-1 text-xs text-muted">After that time it locks again by itself.</p>
      </div>}
      <button className={btn + ' w-full'} onClick={apply}><Lock size={18} />{everyone ? 'Apply to every device' : `Apply to ${pick.size} device${pick.size === 1 ? '' : 's'}`}</button>
      {!item.fresh && <button className={btn2 + ' mt-2 w-full text-danger'} onClick={remove}><Trash2 size={18} />Remove from lock list</button>}
    </Sheet>
  );
}

/* the browsers installed on a device (with their real icons): a website is reached through them, so this shows where the lock works */
function Browsers({ devId }) {
  const [b, setB] = useState([]);
  useEffect(() => { let on = true; api(`/devices/${devId}/apps?kind=browsers&limit=6`).then(r => on && setB(r.items)).catch(() => {}); return () => { on = false; }; }, [devId]);
  if (!b.length) return null;
  return <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">Browsers: {b.map(x => <span key={x.n} className="flex items-center gap-1"><AppIcon app={x} size={16} />{x.n}</span>)}</span>;
}
