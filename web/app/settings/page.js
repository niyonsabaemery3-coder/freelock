'use client';
import { useEffect, useState } from 'react';
import { Download, Fingerprint, KeyRound, LogOut, ShieldCheck, Users } from 'lucide-react';
import Shell from '../../components/Shell';
import { Select, Switch, btn, btn2, card, inp } from '../../components/ui';
import AdminsPanel from '../../components/AdminsPanel';
import PatternPad from '../../components/PatternPad';
import { api, logout, useWorkspace } from '../../lib/store';

const MODES = [['pin', 'PIN'], ['password', 'Password'], ['pattern', 'Pattern'], ['none', 'None']];
const RELOCK = [['0', 'Lock again at once'], ['15', 'After 15 seconds'], ['60', 'After 1 minute'], ['300', 'After 5 minutes']];

export default function SettingsPage() {
  const w = useWorkspace(), cur = (w.user || {}).lock || {}, isOwner = (w.scope || {}).role !== 'admin';
  const [mode, setMode] = useState('pin'), [code, setCode] = useState(''), [fp, setFp] = useState(true), [always, setAlways] = useState(true), [relock, setRelock] = useState('15'), [msg, setMsg] = useState(''), [e, setE] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { if (cur.set) { setMode(cur.mode); setFp(cur.fp); setAlways(!!cur.always); setRelock(String(cur.relock ?? 15)); } }, [cur.set, cur.mode, cur.fp, cur.always, cur.relock]);
  const sameMode = cur.set && cur.mode === mode;      // the saved code stays when only the options change
  const save = async () => {
    setBusy(true); setE(''); setMsg('');
    try { await api('/lock-code', { mode, code, fp, always, relock: Number(relock) }, 'PUT'); setCode(''); setMsg(mode === 'none' ? 'Lock code removed. Locked items are blocked without asking.' : 'Saved and sent to all your devices. Protection is now ' + (always ? 'always on.' : 'on.')); await w.refresh(); }
    catch (x) { setE(x.message); }
    setBusy(false);
  };
  return (
    <Shell title="Settings" err={w.err}>
      {!isOwner && <p className="mb-4 rounded-xl bg-soft px-3 py-2 text-sm">You are managing <b>{w.scope.ownerName || w.scope.ownerEmail}</b>'s devices with limited access. The lock code and admin list below belong to them.</p>}
      {isOwner && <>
      <h2 className="mb-1 flex items-center gap-2 px-1 font-semibold"><KeyRound size={18} className="text-brand" />Lock code</h2>
      <p className="mb-2 px-1 text-sm text-muted">The code people must enter to open a locked app, folder or website on your devices.{cur.set ? ' A code is set.' : ' No code is set yet.'}</p>
      <div className={card + ' mb-6 p-3'}>
        <div role="group" aria-label="Code type" className="mb-3 flex rounded-xl border border-line bg-bg p-0.5">
          {MODES.map(([v, t]) => <button key={v} aria-pressed={mode === v} onClick={() => setMode(v)} className={`h-9 flex-1 rounded-lg text-sm font-semibold ${mode === v ? 'bg-brand text-white' : 'text-muted'}`}>{t}</button>)}</div>
        {mode === 'pattern' && <div className="mb-3"><PatternPad key={cur.set ? 'x' : 'y'} value={code} onChange={setCode} /></div>}
        {(mode === 'pin' || mode === 'password') && <input className={inp + ' mb-3'} type="password" inputMode={mode === 'pin' ? 'numeric' : 'text'} autoComplete="off" placeholder={sameMode ? 'Leave empty to keep the current code' : mode === 'pin' ? 'New PIN, 4 to 8 digits (6+ is safer)' : 'New password'} value={code} onChange={x => setCode(x.target.value)} />}
        {mode !== 'none' && <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={fp} onChange={x => setFp(x.target.checked)} /><Fingerprint size={18} className="text-brand" />Also allow fingerprint on phones</label>}
        {mode !== 'none' && <>
          <div className="mb-3 flex items-start gap-3 rounded-xl border border-line p-3">
            <ShieldCheck size={20} className="mt-0.5 shrink-0 text-brand" />
            <span className="min-w-0 flex-1"><b className="block text-sm">Always-on protection</b>
              <small className="text-muted">Locks start by themselves when a phone turns on and cannot be removed without the code: opening FreeLock's own Settings, Accessibility page or Uninstall screen asks for it. Each device tells you here if protection is off.</small></span>
            <Switch on={always} onChange={() => setAlways(!always)} label="Always-on protection" /></div>
          <div className="mb-3 flex items-center justify-between gap-2 text-sm"><span>Ask the code again</span><Select label="Ask again" value={relock} onChange={setRelock} options={RELOCK} /></div>
        </>}
        {e && <p role="alert" className="mb-2 text-sm text-danger">{e}</p>}{msg && <p role="status" className="mb-2 text-sm text-ok">{msg}</p>}
        <button className={btn + ' w-full'} onClick={save} disabled={busy || (mode !== 'none' && !code && !sameMode)}>Save lock code</button>
      </div>
      <h2 className="mb-1 flex items-center gap-2 px-1 font-semibold"><Download size={18} className="text-brand" />Install on a device</h2>
      <a href="/download" target="_blank" rel="noreferrer" className={btn2 + ' mb-6 w-full'}>Open the download page</a>
      <h2 className="mb-1 flex items-center gap-2 px-1 font-semibold"><Users size={18} className="text-brand" />IT admins</h2>
      <p className="mb-2 px-1 text-sm text-muted">People who may manage your devices too, with only the permissions you choose.</p>
      <div className="mb-6"><AdminsPanel /></div>
      </>}
      <h2 className="mb-1 px-1 font-semibold">Account</h2>
      <div className={card + ' p-3'}><p className="mb-3 truncate text-sm text-muted">{(w.user || {}).email}</p><button className={btn2 + ' w-full text-danger'} onClick={logout}><LogOut size={18} />Log out</button></div>
    </Shell>
  );
}
