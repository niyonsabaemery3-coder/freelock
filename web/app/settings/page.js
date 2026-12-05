'use client';
import { useEffect, useState } from 'react';
import { Download, Fingerprint, KeyRound, LogOut } from 'lucide-react';
import Shell from '../../components/Shell';
import { btn, btn2, card, inp } from '../../components/ui';
import { api, logout, useWorkspace } from '../../lib/store';

const MODES = [['pin', 'PIN (numbers)'], ['password', 'Password'], ['none', 'No lock code']];

export default function SettingsPage() {
  const w = useWorkspace(), cur = (w.user || {}).lock || {};
  const [mode, setMode] = useState('pin'), [code, setCode] = useState(''), [fp, setFp] = useState(true), [msg, setMsg] = useState(''), [e, setE] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { if (cur.set) { setMode(cur.mode); setFp(cur.fp); } }, [cur.set, cur.mode, cur.fp]);
  const save = async () => {
    setBusy(true); setE(''); setMsg('');
    try { await api('/lock-code', { mode, code, fp }, 'PUT'); setCode(''); setMsg(mode === 'none' ? 'Lock code removed. Locked items are blocked without asking.' : 'Lock code saved and sent to all your devices.'); await w.refresh(); }
    catch (x) { setE(x.message); }
    setBusy(false);
  };
  return (
    <Shell title="Settings" err={w.err}>
      <h2 className="mb-1 flex items-center gap-2 px-1 font-semibold"><KeyRound size={18} className="text-brand" />Lock code</h2>
      <p className="mb-2 px-1 text-sm text-muted">The code people must enter to open a locked app, folder or website on your devices.{cur.set ? ' A code is set.' : ' No code is set yet.'}</p>
      <div className={card + ' mb-6 p-3'}>
        <div role="group" aria-label="Code type" className="mb-3 flex rounded-xl border border-line bg-bg p-0.5">
          {MODES.map(([v, t]) => <button key={v} aria-pressed={mode === v} onClick={() => setMode(v)} className={`h-9 flex-1 rounded-lg text-sm font-semibold ${mode === v ? 'bg-brand text-white' : 'text-muted'}`}>{t}</button>)}</div>
        {mode !== 'none' && <input className={inp + ' mb-3'} type="password" inputMode={mode === 'pin' ? 'numeric' : 'text'} autoComplete="off" placeholder={mode === 'pin' ? 'New PIN, 4 to 8 digits (6+ is safer)' : 'New password'} value={code} onChange={x => setCode(x.target.value)} />}
        {mode !== 'none' && <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={fp} onChange={x => setFp(x.target.checked)} /><Fingerprint size={18} className="text-brand" />Also allow fingerprint on phones</label>}
        {e && <p role="alert" className="mb-2 text-sm text-danger">{e}</p>}{msg && <p role="status" className="mb-2 text-sm text-ok">{msg}</p>}
        <button className={btn + ' w-full'} onClick={save} disabled={busy || (mode !== 'none' && !code)}>Save lock code</button>
      </div>
      <h2 className="mb-1 flex items-center gap-2 px-1 font-semibold"><Download size={18} className="text-brand" />Install on a device</h2>
      <a href="/download" target="_blank" rel="noreferrer" className={btn2 + ' mb-6 w-full'}>Open the download page</a>
      <h2 className="mb-1 px-1 font-semibold">Account</h2>
      <div className={card + ' p-3'}><p className="mb-3 truncate text-sm text-muted">{(w.user || {}).email}</p><button className={btn2 + ' w-full text-danger'} onClick={logout}><LogOut size={18} />Log out</button></div>
    </Shell>
  );
}
