'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Circle, Keyboard, Maximize2, Monitor, MonitorPlay, Smartphone, Square, SquareStack } from 'lucide-react';
import Shell from '../../components/Shell';
import { Dot, Empty, btn, btn2, card } from '../../components/ui';
import { useWorkspace, wsUrl } from '../../lib/store';

const MSG = {
  connecting: 'Connecting...', waiting: 'Request sent. Waiting for the person on the device to press Accept.', offline: 'This device is offline. Start the FreeLock agent on it.',
  denied: 'The request was declined, ended or timed out.', error: 'Connection refused: wrong ID or secret key.', idle: ''
};

export default function Remote() {
  const w = useWorkspace(), [id, setId] = useState(null), [st, setSt] = useState('idle');
  const cv = useRef(null), box = useRef(null), ws = useRef(null), kb = useRef(null), last = useRef(0);
  const stop = useCallback(() => { const s = ws.current; ws.current = null; if (s) s.close(); setSt('idle'); }, []);
  useEffect(() => stop, [stop]);

  const connect = dId => {
    const key = w.keyOf(dId) || undefined;
    stop(); setId(dId); setSt('connecting');
    const sock = new WebSocket(wsUrl()); ws.current = sock;
    sock.onopen = () => sock.send(JSON.stringify({ t: 'auth', role: 'view', id: dId, key }));
    sock.onmessage = async e => {
      if (typeof e.data === 'string') {
        const m = JSON.parse(e.data);
        if (m.t === 'ready' || m.t === 'agent') setSt(m.online ? 'connecting' : 'offline');
        else if (m.t === 'waiting') setSt('waiting');
        else if (m.t === 'consent') setSt(m.ok ? 'live' : 'denied');
        else if (m.t === 'error') setSt('error');
        return;
      }
      try {
        const bmp = await createImageBitmap(e.data), c = cv.current; if (!c) return;
        if (c.width !== bmp.width || c.height !== bmp.height) { c.width = bmp.width; c.height = bmp.height; }
        c.getContext('2d').drawImage(bmp, 0, 0); bmp.close(); setSt(s => (s === 'live' ? s : 'live'));
      } catch {}
    };
    sock.onclose = () => { if (ws.current === sock) { ws.current = null; setSt(s => (s === 'error' || s === 'denied' ? s : 'idle')); } };
  };

  const send = m => { const s = ws.current; if (s && s.readyState === 1) s.send(JSON.stringify(m)); };
  const pos = e => { const r = cv.current.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
  const live = st === 'live', dev = w.list.find(d => d.devId === id);

  const keyEv = (e, down) => { if (!live) return; e.preventDefault(); send({ t: 'key', k: e.key, down }); };
  return (
    <Shell title="Remote" err={w.err}>
      {!w.list.length ? <Empty icon={MonitorPlay} text="Add a device first (Devices tab)" /> : <>
        <div className={card + ' mb-3 divide-y divide-line'}>
          {w.list.map(d => (
            <button key={d.devId} disabled={!d.online && id !== d.devId} onClick={() => (id === d.devId && st !== 'idle' ? stop() : connect(d.devId))}
              className={`flex min-h-14 w-full items-center gap-3 px-3 text-left disabled:opacity-50 ${id === d.devId && st !== 'idle' ? 'bg-soft/60' : ''}`}>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft text-brand">{d.type === 'phone' ? <Smartphone size={20} /> : <Monitor size={20} />}</span>
              <span className="min-w-0 flex-1"><b className="block truncate font-semibold">{d.name}</b><small className="flex items-center gap-1.5 text-muted"><Dot on={d.online} />{d.online ? 'Online' : 'Offline'}{d.lastIp ? ` · ${d.lastIp}` : ''}</small></span>
              <span className="text-sm font-semibold text-brand">{id === d.devId && st !== 'idle' ? 'Disconnect' : w.keyOf(d.devId) ? 'Connect' : 'Send request'}</span>
            </button>))}
        </div>

        {MSG[st] && <p role="status" className="mb-3 rounded-xl bg-soft px-3 py-2 text-sm">{MSG[st]}</p>}

        <div ref={box} className={live ? 'rounded-2xl border border-line bg-black p-1' : 'hidden'}>
          <canvas ref={cv} tabIndex={0} aria-label={`Remote screen of ${dev ? dev.name : 'device'}`} className="mx-auto block max-h-[70dvh] max-w-full cursor-crosshair touch-none select-none outline-none"
            onPointerMove={e => { const n = Date.now(); if (n - last.current > 40) { last.current = n; send({ t: 'move', ...pos(e) }); } }}
            onPointerDown={e => { e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); send({ t: 'down', b: e.button, ...pos(e) }); }}
            onPointerUp={e => send({ t: 'up', b: e.button, ...pos(e) })}
            onWheel={e => send({ t: 'wheel', dy: e.deltaY })} onContextMenu={e => e.preventDefault()}
            onKeyDown={e => keyEv(e, true)} onKeyUp={e => keyEv(e, false)} />
        </div>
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
      </>}
    </Shell>
  );
}
