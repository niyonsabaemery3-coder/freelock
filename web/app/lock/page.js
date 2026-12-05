'use client';
import { useMemo, useState } from 'react';
import { Globe, Folder, LayoutGrid, Lock, LockOpen, Plus, Search, Trash2 } from 'lucide-react';
import Shell from '../../components/Shell';
import { Empty, Select, Switch, btn, card, inp } from '../../components/ui';
import { api, useWorkspace } from '../../lib/store';

const TABS = [['apps', 'Apps', LayoutGrid, 'App name, e.g. chrome'], ['folders', 'Folders', Folder, 'Folder path (saved; agent does not enforce folders yet)'], ['sites', 'Websites', Globe, 'example.com']];
const norm = (tab, v) => { v = v.trim(); return tab === 'sites' ? v.toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0] : v; };

export default function LockPage() {
  const w = useWorkspace(), selected = w.selected.filter(d => w.keyOf(d.devId)), skipped = w.selected.length - selected.length, total = selected.length;
  const [tab, setTab] = useState('apps'), [flt, setFlt] = useState('all'), [q, setQ] = useState(''), [txt, setTxt] = useState(''), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();

  const items = useMemo(() => {
    const m = new Map();
    selected.forEach(d => (d.policy[tab] || []).forEach(x => { const k = x.n.toLowerCase(), e = m.get(k) || { n: x.n, on: 0 }; if (x.on) e.on++; m.set(k, e); }));
    return [...m.values()].map(i => ({ ...i, st: i.on === total ? 'on' : i.on ? 'mix' : 'off' })).sort((a, b) => a.n.localeCompare(b.n));
  }, [selected, tab, total]);
  const shown = items.filter(i => i.n.toLowerCase().includes(q.trim().toLowerCase()) && (flt === 'all' || (flt === 'locked' ? i.st !== 'off' : i.st !== 'on')));
  const allOn = items.length > 0 && items.every(i => i.st === 'on');

  const apply = async fn => {
    setBusy(true); setMsg('');
    try {
      await Promise.all(selected.map(d => { const pol = JSON.parse(JSON.stringify(d.policy)); pol[tab] = fn(pol[tab] || []); return api(`/devices/${d.devId}/policy`, { key: w.keyOf(d.devId), policy: pol }, 'PUT'); }));
      await w.refresh();
    } catch (e) { setMsg(e.message); }
    setBusy(false);
  };
  const put = (a, n, on) => (a.some(x => same(x.n, n)) ? a.map(x => (same(x.n, n) ? { ...x, on } : x)) : [...a, { n, on }]);
  const add = () => { const n = norm(tab, txt); if (!n) return; if (tab === 'sites' && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(n)) return setMsg('Enter a valid domain, e.g. example.com'); setTxt(''); apply(a => put(a, n, true)); };

  return (
    <Shell title={`Lock · ${total} device${total === 1 ? '' : 's'}`} err={w.err || msg}>
      {!total ? <Empty icon={Lock} text={skipped ? 'Locking needs the secret key. Add the device with its key (Devices tab).' : 'Add a device first (Devices tab)'} /> : <>
        <div className="mb-2 flex gap-2">
          <div role="group" aria-label="Lock type" className="flex flex-1 rounded-xl border border-line bg-bg p-0.5">
            {TABS.map(([id, t, I]) => <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)} className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold ${tab === id ? 'bg-brand text-white' : 'text-muted'}`}><I size={16} className="hidden sm:block" />{t}</button>)}</div>
          <Select label="Show" value={flt} onChange={setFlt} options={[['all', 'All'], ['locked', 'Locked'], ['unlocked', 'Unlocked']]} />
        </div>
        <div className="mb-2 flex gap-2"><div className="relative flex-1"><Search size={18} className="absolute left-3 top-3 text-muted" />
          <input className={inp + ' h-10 pl-10'} type="search" placeholder={`Search ${tab}`} aria-label={`Search ${tab}`} value={q} onChange={e => setQ(e.target.value)} /></div></div>
        <form className="mb-3 flex gap-2" onSubmit={e => { e.preventDefault(); add(); }}>
          <input className={inp + ' h-10'} placeholder={TABS.find(t => t[0] === tab)[3]} aria-label="Add to lock list" value={txt} onChange={e => setTxt(e.target.value)} autoCapitalize="off" />
          <button className={btn + ' h-10 px-3'} disabled={busy || !txt.trim()} aria-label="Add"><Plus size={18} /></button></form>

        <div className="mb-1.5 flex min-h-9 items-center px-1 text-sm text-muted"><span className="flex-1">{items.length} {tab} · {items.filter(i => i.st !== 'off').length} locked</span>
          <button disabled={busy || !items.length} className="flex items-center gap-1 rounded-lg px-2 py-1.5 font-semibold text-brand hover:bg-soft disabled:opacity-40"
            onClick={() => apply(a => items.reduce((o, i) => put(o, i.n, !allOn), a))}>{allOn ? <LockOpen size={16} /> : <Lock size={16} />}{allOn ? 'Unlock all' : 'Lock all'}</button></div>
        {shown.length ? <div className={card + ' divide-y divide-line'}>{shown.map(i => (
          <div key={i.n} className="flex min-h-14 items-center gap-3 px-3">
            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${i.st === 'off' ? 'bg-soft text-brand' : 'bg-brand text-white'}`}>{i.st === 'off' ? <LockOpen size={18} /> : <Lock size={18} />}</span>
            <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{i.n}</b>{total > 1 && <small className="text-muted">{i.on}/{total} devices</small>}</span>
            <Switch label={`Lock ${i.n}`} on={i.st === 'on'} mixed={i.st === 'mix'} onChange={() => !busy && apply(a => put(a, i.n, i.st !== 'on'))} />
            <button aria-label={`Delete ${i.n}`} className="rounded-lg p-2 hover:bg-soft" onClick={() => apply(a => a.filter(x => !same(x.n, i.n)))}><Trash2 size={18} /></button>
          </div>))}</div> : <Empty icon={Search} text={items.length ? 'No results' : `No ${tab} yet`} />}
        {skipped > 0 && <p className="mt-3 rounded-xl bg-soft px-3 py-2 text-sm">{skipped} selected device{skipped === 1 ? ' has' : 's have'} no secret key saved and {skipped === 1 ? 'is' : 'are'} skipped here.</p>}
        <p className="mt-3 px-1 text-xs text-muted">Changes apply to the {total} selected device{total === 1 ? '' : 's'} and reach online agents instantly. Select one device (or a group) on the Devices tab to give different devices different permissions.</p>
      </>}
    </Shell>
  );
}
