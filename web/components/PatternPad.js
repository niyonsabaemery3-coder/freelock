'use client';
import { useRef, useState } from 'react';

/* 3 x 3 dots. Draw with finger / mouse. value = "0-1-2-5" (dot numbers 0..8, left to right, top to bottom). */
export default function PatternPad({ value, onChange, size = 220 }) {
  const box = useRef(null), [path, setPath] = useState(value ? String(value).split('-').map(Number) : []), [pt, setPt] = useState(null), drawing = useRef(false);
  const cell = size / 3, pos = i => [(i % 3) * cell + cell / 2, Math.floor(i / 3) * cell + cell / 2];
  const local = e => { const r = box.current.getBoundingClientRect(); return [(e.clientX - r.left) * (size / r.width), (e.clientY - r.top) * (size / r.height)]; };
  const hit = (x, y) => { for (let i = 0; i < 9; i++) { const [cx, cy] = pos(i); if (Math.hypot(x - cx, y - cy) < cell * 0.28) return i; } return -1; };
  const move = e => {
    if (!drawing.current) return;
    const [x, y] = local(e); setPt([x, y]); const i = hit(x, y);
    if (i >= 0) setPath(p => (p.includes(i) ? p : [...p, i]));
  };
  const down = e => { e.preventDefault(); box.current.setPointerCapture(e.pointerId); drawing.current = true; setPath([]); onChange(''); move(e); };
  const up = () => { if (!drawing.current) return; drawing.current = false; setPt(null); setPath(p => { onChange(p.length >= 4 ? p.join('-') : ''); return p; }); };
  const pts = path.map(pos);
  return (
    <div className="mx-auto" style={{ width: size, maxWidth: '100%' }}>
      <svg ref={box} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Pattern pad: draw a line through at least 4 dots" className="touch-none select-none rounded-2xl border border-line bg-bg"
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        {pts.length > 1 && <polyline points={pts.map(p => p.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" className="text-brand" />}
        {pts.length > 0 && pt && <line x1={pts[pts.length - 1][0]} y1={pts[pts.length - 1][1]} x2={pt[0]} y2={pt[1]} stroke="currentColor" strokeWidth="5" strokeLinecap="round" className="text-brand opacity-60" />}
        {Array.from({ length: 9 }, (_, i) => { const [x, y] = pos(i), on = path.includes(i); return <circle key={i} cx={x} cy={y} r={on ? 12 : 8} className={on ? 'fill-brand' : 'fill-slate-400'} />; })}
      </svg>
      <p className="mt-1 text-center text-xs text-muted">{path.length === 0 ? 'Draw your pattern' : path.length < 4 ? 'Join at least 4 dots' : 'Pattern ready'}</p>
    </div>
  );
}
