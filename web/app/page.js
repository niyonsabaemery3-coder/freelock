'use client';
import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Download, KeyRound, Minus, Monitor, MonitorPlay, Pencil, Plus, Search, Share2, Smartphone, Trash2, Users } from 'lucide-react';
import Shell from '../components/Shell';
import { Dot, Empty, Select, Sheet, btn, btn2, card, inp } from '../components/ui';
import { api, uid, useWorkspace } from '../lib/store';

const DevIcon = ({ d, ...p }) => (d.type === 'phone' ? <Smartphone {...p} /> : <Monitor {...p} />);

export default function Devices() {
  const w = useWorkspace(), { list, sel } = w, canManage = (w.scope || {}).perms?.settings !== false;
  const [q, setQ] = useState(''), [df, setDf] = useState('all'), [typeFilter, setTypeFilter] = useState('all'), [open, setOpen] = useState({}), [sheet, setSheet] = useState(null);
  const ql = q.trim().toLowerCase(), match = d => !ql || d.name.toLowerCase().includes(ql) || d.devId.toLowerCase().includes(ql);
  const groups = w.groups.map(g => { const ds = g.ids.map(i => list.find(d => d.devId === i)).filter(Boolean), hit = !ql || g.name.toLowerCase().includes(ql); return { g, ds, hit, vis: hit ? ds : ds.filter(match) }; }).filter(x => x.hit || x.vis.length);
  const devs = list.filter(d => match(d) && (typeFilter === 'all' || d.type === typeFilter) && (df === 'all' || (df === 'online' ? d.online : df === 'offline' && !d.online)));
  const all = list.length > 0 && sel.length === list.length;
  const canRemote = (w.scope || {}).perms?.remote !== false;

  const Row = ({ d, nested }) => {
    const on = sel.includes(d.devId);
    return (
      <div className={`flex items-center gap-2 px-3 ${nested ? 'min-h-12 pl-6' : 'min-h-14'} ${on ? 'bg-soft/60' : ''}`}>
        <button onClick={() => w.toggleDev(d.devId)} aria-pressed={on} aria-label={`${on ? 'Deselect' : 'Select'} ${d.name}`} className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left">
          <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${on ? 'bg-brand text-white' : 'bg-soft text-brand'}`}>{on ? <Check size={20} /> : <DevIcon d={d} size={20} />}</span>
          <span className="min-w-0"><b className="block truncate font-semibold">{d.name}</b>
            <small className="flex items-center gap-1.5 text-muted"><Dot on={d.online} />{d.online ? 'Online' : 'Offline'}{d.nApps ? ` · ${d.nApps} apps` : ''}{d.online && d.prot && (d.prot.ok ? <span className="text-ok"> · Protected</span> : <span className="font-semibold text-danger" title={(d.prot.issues || []).join(', ')}> · Protection OFF</span>)}{d.online && d.prot && d.prot.ver > 0 && d.prot.ver < ((w.latest || {})[d.prot.kind === 'agent' ? 'agent' : 'apk'] || 0) && <span className="font-semibold text-brand"> · Update available</span>}</small></span>
        </button>
        {!nested && <button onClick={() => setSheet({ cred: d.devId })} aria-label={`Details: ${d.name}`} className="rounded-lg p-2 hover:bg-soft"><KeyRound size={20} /></button>}
        {canRemote && <button onClick={() => window.location.assign(`/remote?device=${encodeURIComponent(d.devId)}`)} aria-label={`Connect to ${d.name}`} title={d.online ? `Connect to ${d.name}` : `${d.name} is offline`} disabled={!d.online} className="rounded-lg p-2 text-brand hover:bg-soft disabled:opacity-40"><MonitorPlay size={20} /></button>}
      </div>
    );
  };

  return (
    <Shell title="Devices" err={w.err}>
      <div className="mb-3 flex gap-2">
        <div className="relative min-w-0 flex-1"><Search size={18} className="absolute left-3 top-3 text-muted" />
          <input className={inp + ' h-10 pl-10'} type="search" placeholder="Search devices and groups" aria-label="Search devices and groups" value={q} onChange={e => setQ(e.target.value)} /></div>
        <Select label="Filter device type" value={typeFilter} onChange={setTypeFilter} options={ [['all', 'All types'], ['phone', 'Phones'], ['desktop', 'Computers']]} />
        {canManage && <button className={btn + ' h-10 px-3'} onClick={() => setSheet('add')}><Plus size={18} />Add</button>}
      </div>
      <div role="group" aria-label="Filter devices" className="mb-3 grid grid-cols-4 gap-1 rounded-xl bg-soft p-1">
        {[['all', 'All'], ['unlinked', 'Not connected'], ['offline', 'Offline'], ['online', 'Online']].map(([value, label]) => (
          <button key={value} type="button" aria-pressed={df === value} onClick={() => setDf(value)}
            className={`min-h-9 rounded-lg px-1 text-xs font-semibold sm:text-sm ${df === value ? 'bg-white text-brand shadow-sm' : 'text-muted hover:text-ink'}`}>{label}</button>
        ))}
      </div>

      {df === 'unlinked' ? <div className={card + ' p-4'}>
        <p className="font-semibold">Devices not connected to this account</p>
        <p className="mt-1 text-sm text-muted">Unlinked devices cannot be discovered automatically. Add one with its Device ID and secret key; it will then appear in this account.</p>
        {canManage && <button className={btn + ' mt-3 w-full'} onClick={() => setSheet('add')}><Plus size={18} />Add device</button>}
      </div> : !list.length ? <Empty icon={Monitor} text="No devices yet. Tap Add, install FreeLock on a phone or PC and log in with this account." /> : <>
        <div className="mb-1.5 flex min-h-9 items-center gap-1 px-1 text-sm text-muted">
          <span className="flex-1">{sel.length} of {list.length} selected</span>
          <button className="rounded-lg px-2 py-1.5 font-semibold text-brand hover:bg-soft" onClick={() => w.setSel(all ? [sel[0]] : list.map(d => d.devId))}>{all ? 'Only one' : 'Select all'}</button>
        </div>

        <div className="mb-1 mt-3 flex min-h-9 items-center justify-between px-1 text-sm font-semibold text-muted">Groups
          {canManage && <button className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-brand hover:bg-soft" onClick={() => setSheet({ group: '' })}><Plus size={16} />New group</button>}</div>
        {groups.length ? <div className={card + ' divide-y divide-line'}>
          {groups.map(({ g, ds, hit, vis }) => {
            const n = ds.filter(d => sel.includes(d.devId)).length, st = !n ? 0 : n === ds.length ? 2 : 1, isOpen = open[g.id] || (!!ql && !hit);
            return (
              <div key={g.id}>
                <div className={`flex min-h-14 items-center gap-2 px-3 ${st ? 'bg-soft/60' : ''}`}>
                  <button onClick={() => w.toggleGroup(g)} aria-pressed={st === 2 ? true : st === 1 ? 'mixed' : false} aria-label={`Select group ${g.name}`} className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left">
                    <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${st ? 'bg-brand text-white' : 'bg-soft text-brand'}`}>{st === 2 ? <Check size={20} /> : st === 1 ? <Minus size={20} /> : <Users size={20} />}</span>
                    <span className="min-w-0"><b className="block truncate font-semibold">{g.name}</b><small className="text-muted">{n}/{ds.length} selected</small></span>
                  </button>
                  <button onClick={() => setOpen({ ...open, [g.id]: !open[g.id] })} aria-expanded={!!isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} devices in ${g.name}`} className="rounded-lg p-2 hover:bg-soft">{isOpen ? <ChevronUp size={20} /> : <ChevronDown size={20} />}</button>
                </div>
                {isOpen && <div className="divide-y divide-line border-t border-line bg-bg">
                  {vis.map(d => <Row key={d.devId} d={d} nested />)}
                  {hit && <div className="flex gap-2 py-2 pl-6 pr-3">
                    <button className={btn2 + ' h-9 text-sm'} onClick={() => setSheet({ group: g.id })}><Pencil size={16} />Edit</button>
                    <button className={btn2 + ' h-9 text-sm'} onClick={() => w.saveGroups(w.groups.filter(x => x.id !== g.id))}><Trash2 size={16} />Delete</button></div>}
                </div>}
              </div>
            );
          })}
        </div> : <p className="px-1 text-sm text-muted">{w.groups.length ? 'No groups match.' : 'Create a group to manage several devices together.'}</p>}

        <p className="mb-1 mt-4 px-1 text-sm font-semibold text-muted">Devices</p>
        {devs.length ? <div className={card + ' divide-y divide-line'}>{devs.map(d => <Row key={d.devId} d={d} />)}</div> : <Empty icon={Search} text="No devices found" />}
      </>}

      {sheet === 'add' && <AddSheet w={w} onClose={() => setSheet(null)} />}
      {sheet && sheet.group !== undefined && <GroupSheet w={w} id={sheet.group} onClose={() => setSheet(null)} />}
      {sheet && sheet.cred && <CredSheet w={w} id={sheet.cred} onClose={() => setSheet(null)} />}
    </Shell>
  );
}

function AddSheet({ w, onClose }) {
  const [id, setId] = useState(''), [key, setKey] = useState(''), [e, setE] = useState(''), [busy, setBusy] = useState(false), [adv, setAdv] = useState(false);
  const go = async () => {
    setBusy(true); setE('');
    try {
      const devId = id.trim().toUpperCase();
      if (!/^FL-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(devId)) throw new Error('Device ID looks like FL-XXXX-XXXX');
      await api('/devices/claim', { id: devId, key: key.replace(/\s/g, '').toUpperCase() });
      await w.refresh();
      onClose();
      if ((w.scope || {}).perms?.remote !== false) window.location.assign(`/remote?device=${encodeURIComponent(devId)}`);
    } catch (x) { setE(x.message); }
    setBusy(false);
  };
  return (
    <Sheet title="Add device" onClose={onClose}>
      <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm text-muted">
        <li>On the phone or computer, open the download link below and install FreeLock.</li>
        <li>In the app, <b>log in with this same account</b> (email + password or Google).</li>
        <li>The device appears here by itself. Nothing to copy or type.</li>
      </ol>
      <a href="/download" target="_blank" rel="noreferrer" className={btn + ' mb-3 w-full'}><Download size={18} />Open the download page</a>
      <button className={btn2 + ' w-full'} onClick={() => setAdv(!adv)}>{adv ? 'Hide' : 'Device already running without login? Add with ID + key'}</button>
      {adv && <div className="mt-3">
        <p className="mb-3 text-sm text-muted">After adding, FreeLock will try to connect. If the device has “Always ask me” enabled, accept the request on that device.</p>
        <label className="mb-1 block text-sm font-semibold" htmlFor="did">Device ID</label>
        <input id="did" className={inp + ' mb-3 font-mono uppercase'} placeholder="FL-XXXX-XXXX" autoCapitalize="characters" autoComplete="off" value={id} onChange={e => setId(e.target.value)} />
        <label className="mb-1 block text-sm font-semibold" htmlFor="dkey">Secret key</label>
        <input id="dkey" type="password" className={inp + ' mb-3 font-mono uppercase'} autoComplete="off" value={key} onChange={e => setKey(e.target.value)} onKeyDown={e => e.key === 'Enter' && go()} />
        {e && <p role="alert" className="mb-3 text-sm text-danger">{e}</p>}
        <button className={btn + ' w-full'} onClick={go} disabled={busy || !id || !key}><Plus size={18} />{busy ? 'Checking...' : 'Add device'}</button>
      </div>}
    </Sheet>
  );
}

function GroupSheet({ w, id, onClose }) {
  const g = w.groups.find(x => x.id === id), [name, setName] = useState(g ? g.name : ''), [ids, setIds] = useState(new Set(g ? g.ids : w.sel)), [e, setE] = useState(''), [q, setQ] = useState('');
  const save = () => {
    const n = name.trim();
    if (!n) return setE('Give the group a name.'); if (!ids.size) return setE('Select at least one device.');
    if (w.groups.some(x => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) return setE('A group with this name already exists.');
    w.saveGroups(g ? w.groups.map(x => (x.id === id ? { ...x, name: n, ids: [...ids] } : x)) : [...w.groups, { id: uid(), name: n, ids: [...ids] }]); onClose();
  };
  const shown = w.list.filter(d => !q || d.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <Sheet title={g ? 'Edit group' : 'New group'} onClose={onClose}>
      <label className="mb-1 block text-sm font-semibold" htmlFor="gn">Name</label>
      <input id="gn" className={inp + ' mb-3'} maxLength={20} placeholder="Office" value={name} onChange={e => setName(e.target.value)} />
      <p className="mb-1 text-sm font-semibold">Devices</p>
      {w.list.length > 6 && <input type="search" className={inp + ' mb-2 h-10'} placeholder="Search devices" aria-label="Search devices" value={q} onChange={e => setQ(e.target.value)} />}
      <div className="mb-3 flex flex-wrap gap-2">{shown.map(d => { const on = ids.has(d.devId); return (
        <button key={d.devId} aria-pressed={on} onClick={() => setIds(p => { const n = new Set(p); on ? n.delete(d.devId) : n.add(d.devId); return n; })}
          className={`flex h-11 items-center gap-2 rounded-xl border px-3 text-sm font-semibold ${on ? 'border-brand bg-brand text-white' : 'border-line text-muted'}`}><DevIcon d={d} size={18} />{d.name}</button>); })}</div>
      {e && <p role="alert" className="mb-3 text-sm text-danger">{e}</p>}
      <button className={btn + ' w-full'} onClick={save}>Save group</button>
    </Sheet>
  );
}

function CredSheet({ w, id, onClose }) {
  const d = w.list.find(x => x.devId === id), [done, setDone] = useState(''), [shareErr, setShareErr] = useState('');
  if (!d) return null;
  const copy = t => { try { navigator.clipboard.writeText(t); setDone('id'); setTimeout(() => setDone(''), 1500); } catch {} };
  const share = async () => {
    setShareErr('');
    const url = new URL('/remote', window.location.origin);
    url.searchParams.set('invite', d.devId);
    url.searchParams.set('type', d.type);
    try {
      if (navigator.share) await navigator.share({ title: 'FreeLock device invite', text: 'Request access to this device. Its owner must accept before access is granted.', url: url.toString() });
      else if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(url.toString());
      else { setShareErr('Sharing is not supported in this browser.'); return; }
      setDone('share'); setTimeout(() => setDone(''), 1500);
    } catch (e) {
      if (e.name !== 'AbortError') setShareErr('Could not share the invitation: ' + e.message);
    }
  };
  return (
    <Sheet title={d.name} onClose={onClose}>
      <p className="mb-1 text-sm font-semibold">Device ID</p>
      <div className="mb-3 flex gap-2"><code className="flex h-11 min-w-0 flex-1 items-center truncate rounded-xl border border-line px-3 font-mono">{d.devId}</code>
        <button className={btn2 + ' px-3'} aria-label="Copy Device ID" onClick={() => copy(d.devId)}>{done ? <Check size={18} /> : <Copy size={18} />}</button></div>
      <button className={btn2 + ' w-full'} onClick={share}>{done === 'share' ? <Check size={18} /> : <Share2 size={18} />}Share invite</button>
      <p className="mt-2 text-xs text-muted">The invite shares the device ID and type, never the secret key. The device must accept the request before access is granted.</p>
      {shareErr && <p role="alert" className="mt-2 text-sm text-danger">{shareErr}</p>}
      <p className="mb-3 text-sm text-muted">{d.type === 'phone' ? 'Phone' : 'Computer'} · {d.online ? 'online' : 'offline'} · {d.nApps || 0} apps and {d.nFolders || 0} folders known</p>
      {(w.scope || {}).perms?.settings !== false && <button className={btn2 + ' mt-2 w-full text-danger'} onClick={async () => { await api('/devices/' + d.devId, null, 'DELETE'); w.setSel(w.sel.filter(x => x !== id)); await w.refresh(); onClose(); }}><Trash2 size={18} />Remove from my account</button>}
    </Sheet>
  );
}
