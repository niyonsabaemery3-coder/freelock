'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Circle, Keyboard, Maximize2, Monitor, MonitorPlay, Smartphone, Square, SquareStack, Video } from 'lucide-react';
import Shell from '../../components/Shell';
import { Dot, Empty, btn, btn2, card } from '../../components/ui';
import { getAs, getToken, useWorkspace, wsUrl } from '../../lib/store';
import RemoteDesktop from '../../components/RemoteDesktop';

const MSG = {
  connecting: 'Connecting...', waiting: 'Request sent. Waiting for the person on the device to press Accept.', offline: 'This device is offline. Start the FreeLock agent on it.',
  denied: 'The request was declined, ended or timed out.', error: 'Connection refused. Log in again.', idle: ''
};

export default function Remote() {
  const w = useWorkspace({ requireAuth: false }), [id, setId] = useState(null), [st, setSt] = useState('idle');
  const cv = useRef(null), box = useRef(null), ws = useRef(null), kb = useRef(null), last = useRef(0), frame = useRef({ busy: false, next: null });
  const autoConnect = useRef('');
  const [inviteId, setInviteId] = useState(null), [inviteType, setInviteType] = useState('shared'), [inviteError, setInviteError] = useState('');
  const [note, setNote] = useState(''), [rec, setRec] = useState(false), [secs, setSecs] = useState(0), recorder = useRef(null), chunks = useRef([]), tick = useRef(null), recName = useRef('screen');

  useEffect(() => {
    const invite = new URLSearchParams(window.location.search).get('invite');
    if (invite) {
      const normalized = invite.trim().toUpperCase();
      if (/^FL-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalized)) {
        setInviteId(normalized);
        setInviteType(new URLSearchParams(window.location.search).get('type') === 'phone' ? 'phone' : 'desktop');
      }
      else setInviteError('This invitation link is invalid.');
    } else if (!getToken()) window.location.replace('/login/');
  }, []);

  /* ---- screen recording: what is on the canvas is saved as a video file in this browser ---- */
  const stopRec = useCallback(() => { const r = recorder.current; recorder.current = null; clearInterval(tick.current); setRec(false); if (r && r.state !== 'inactive') r.stop(); }, []);
  const startRec = () => {
    const c = cv.current; if (!c || !c.captureStream || typeof MediaRecorder === 'undefined') return;
    const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(c.captureStream(30), { mimeType: mime, videoBitsPerSecond: 2500000 }); chunks.current = [];
    r.ondataavailable = e => { if (e.data.size) chunks.current.push(e.data); };
    r.onstop = () => {
      const url = URL.createObjectURL(new Blob(chunks.current, { type: 'video/webm' })), a = document.createElement('a');
      a.href = url; a.download = `freelock-${recName.current}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.webm`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); chunks.current = [];
    };
    r.start(1000); recorder.current = r; setRec(true); setSecs(0); tick.current = setInterval(() => setSecs(s => s + 1), 1000);
  };

  const stop = useCallback(() => { stopRec(); const s = ws.current; ws.current = null; if (s) s.close(); setSt('idle'); }, [stopRec]);
  useEffect(() => stop, [stop]);

  const connect = useCallback((dId, requestOnly = false) => {
    stop(); setId(dId); setSt('connecting');
    const sock = new WebSocket(wsUrl()); ws.current = sock; frame.current = { busy: false, next: null };
    sock.onopen = () => {
      const auth = { t: 'auth', role: 'view', id: dId };
      if (!requestOnly) { auth.token = getToken(); auth.as = getAs() || undefined; }
      try { const k = sessionStorage.getItem('fl-key-' + dId); if (requestOnly && k) auth.key = k; } catch {}
      sock.send(JSON.stringify(auth));
    };
    /* Only the NEWEST picture is drawn: if frames arrive faster than they can be shown, the old ones are skipped (still acknowledged), so the screen is never behind. */
    const draw = async () => {
      const f = frame.current; if (f.busy) return; f.busy = true;
      while (f.next && ws.current === sock) {
        const blob = f.next; f.next = null;
        try {
          const bmp = await createImageBitmap(blob), c = cv.current;
          if (c) {
            const same = c.width === bmp.width && c.height === bmp.height, ratio = Math.abs(c.width / c.height - bmp.width / bmp.height) < 0.02;
            if (!same && !(rec_.current && ratio)) { c.width = bmp.width; c.height = bmp.height; }   // while recording only a real change of shape resizes (the video keeps its size)
            c.getContext('2d', { alpha: false }).drawImage(bmp, 0, 0, c.width, c.height); setSt(s => (s === 'live' ? s : 'live'));
          }
          bmp.close();
        } catch {}
        if (sock.readyState === 1) sock.send('{"t":"ack"}');
      }
      f.busy = false;
    };
    sock.onmessage = e => {
      if (typeof e.data !== 'string') { const f = frame.current; if (f.next && sock.readyState === 1) sock.send('{"t":"ack"}'); f.next = e.data; draw(); return; }
      {
        const m = JSON.parse(e.data);
        if (m.t === 'ready' || m.t === 'agent') setSt(m.online ? 'connecting' : 'offline');
        else if (m.t === 'waiting') setSt('waiting');
        else if (m.t === 'consent') setSt(m.ok ? 'live' : 'denied');
        else if (m.t === 'error') setSt('error');
        else if (m.t === 'launched') { setNote(m.ok ? `Opening ${m.n}...` : (m.msg || `Could not open ${m.n}`)); setTimeout(() => setNote(''), 5000); }
        return;
      }
    };
    sock.onclose = () => { if (ws.current === sock) { ws.current = null; setSt(s => (s === 'error' || s === 'denied' ? s : 'idle')); } };
  }, [stop]);
  useEffect(() => {
    if (inviteId) return;
    const requested = new URLSearchParams(window.location.search).get('device');
    if (!requested || autoConnect.current === requested || !w.list.some(d => d.devId === requested)) return;
    autoConnect.current = requested;
    connect(requested);
  }, [connect, inviteId, w.list]);

  const send = m => { const s = ws.current; if (s && s.readyState === 1) s.send(JSON.stringify(m)); };
  const pos = e => { const r = cv.current.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  const live = st === 'live', dev = inviteId ? { devId: inviteId, name: 'Shared device', type: inviteType } : w.list.find(d => d.devId === id), rec_ = useRef(false);
  rec_.current = rec; recName.current = (dev && dev.name || 'screen').replace(/[^\w-]+/g, '_');

  const keyEv = (e, down) => { if (!live) return; e.preventDefault(); send({ t: 'key', k: e.key, down }); };
  const screen = (
      <div ref={box} className={live ? 'relative rounded-2xl border border-line bg-black p-1' : 'hidden'}>
          {live && typeof MediaRecorder !== 'undefined' && <div className="absolute right-3 top-3 z-10 flex items-center gap-2 rounded-full bg-black/60 py-1 pl-3 pr-1 text-white">
            {rec && <span role="status" className="flex items-center gap-1.5 text-xs font-semibold tabular-nums"><span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />{String(Math.floor(secs / 60)).padStart(2, '0')}:{String(secs % 60).padStart(2, '0')}</span>}
            <button onClick={rec ? stopRec : startRec} aria-label={rec ? 'Stop recording and save' : 'Record this screen'} title={rec ? 'Stop and save the video' : 'Record this screen'} className="grid h-8 w-8 place-items-center rounded-full hover:bg-white/20">{rec ? <Square size={16} className="fill-red-500 text-red-500" /> : <Video size={18} />}</button></div>}
          <canvas ref={cv} tabIndex={0} aria-label={`Remote screen of ${dev ? dev.name : 'device'}`} className="mx-auto block max-h-[65dvh] max-w-full cursor-crosshair touch-none select-none outline-none"
            onPointerMove={e => { const n = Date.now(); if (n - last.current > 25) { last.current = n; send({ t: 'move', ...pos(e) }); } }}
            onPointerDown={e => { e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); send({ t: 'down', b: e.button, ...pos(e) }); }}
            onPointerUp={e => send({ t: 'up', b: e.button, ...pos(e) })}
            onWheel={e => send({ t: 'wheel', dy: e.deltaY })} onContextMenu={e => e.preventDefault()}
            onKeyDown={e => keyEv(e, true)} onKeyUp={e => keyEv(e, false)} />
        </div>
  );
  const controls = (
      <>
        {live && <>
          {dev && dev.type === 'phone' && <div className="mt-3 flex gap-2">
            {[['back', 'Back', ArrowLeft], ['home', 'Home', Circle], ['recents', 'Recent apps', SquareStack]].map(([a, t, I]) => <button key={a} className={btn2 + ' flex-1'} onClick={() => send({ t: 'nav', a })}><I size={18} />{t}</button>)}</div>}
          <div className="mt-3 flex gap-2">
            <button className={btn2 + ' flex-1'} onClick={() => kb.current && kb.current.focus()}><Keyboard size={18} />Keyboard</button>
            <button className={btn2 + ' flex-1'} onClick={() => box.current && box.current.requestFullscreen && box.current.requestFullscreen()}><Maximize2 size={18} />Full screen</button>
            <button className={btn + ' flex-1 !bg-danger'} onClick={stop}><Square size={16} />Stop</button></div>
          <input ref={kb} aria-label="Type on remote device" autoCapitalize="off" autoComplete="off" className="absolute -left-[999px] opacity-0" value=""
            onChange={e => send({ t: 'type', text: e.target.value })} onKeyDown={e => { if (['Enter', 'Backspace'].includes(e.key)) { send({ t: 'key', k: e.key, down: true }); send({ t: 'key', k: e.key, down: false }); } }} />
          <p className="mt-2 px-1 text-xs text-muted">Click or tap the screen to control it. The person at the device can end the session at any time.</p>
        </>}
      </>
  );
  const desk = !inviteId && !!dev && st !== 'idle';
  return (
    <Shell title={inviteId ? 'Shared device' : 'Remote'} err={w.err || inviteError} publicAccess={!!inviteId || !!inviteError}>
      {inviteId ? <div className={card + ' mb-3 p-4'}>
        <p className="font-semibold">Request access to a FreeLock device</p>
        <p className="mt-1 text-sm text-muted">Device ID: <code>{inviteId}</code>. The device owner must accept before you can view or control it.</p>
        <button className={btn + ' mt-3 w-full'} disabled={['connecting', 'waiting', 'live'].includes(st)} onClick={() => connect(inviteId, true)}>
          <MonitorPlay size={18} />{st === 'waiting' ? 'Waiting for Accept...' : st === 'live' ? 'Connected' : 'Request connection'}
        </button>
      </div> : !w.list.length ? <Empty icon={MonitorPlay} text="Add a device first (Devices tab)" /> : <>
        <div className={card + ' mb-3 divide-y divide-line'}>
          {w.list.map(d => (
            <button key={d.devId} disabled={!d.online && id !== d.devId} onClick={() => (id === d.devId && st !== 'idle' ? stop() : connect(d.devId))}
              className={`flex min-h-14 w-full items-center gap-3 px-3 text-left disabled:opacity-50 ${id === d.devId && st !== 'idle' ? 'bg-soft/60' : ''}`}>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft text-brand">{d.type === 'phone' ? <Smartphone size={20} /> : <Monitor size={20} />}</span>
              <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{d.name}</b><small className="flex items-center gap-1.5 text-muted"><Dot on={d.online} />{d.online ? 'Online' : 'Offline'}</small></span>
              <span className="text-sm font-semibold text-brand">{id === d.devId && st !== 'idle' ? 'Disconnect' : 'Connect'}</span>
            </button>))}
        </div>
      </>}
      {MSG[st] && <p role="status" className="mb-3 rounded-xl bg-soft px-3 py-2 text-sm">{MSG[st]}</p>}
      {desk ? <RemoteDesktop key={dev.devId} dev={dev} send={send} note={note} live={live} status={MSG[st]} onClose={stop} screen={screen} controls={controls} /> : <>{screen}{controls}</>}
    </Shell>
  );
}
