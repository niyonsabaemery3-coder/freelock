'use client';
import { useEffect, useRef } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';

export const inp = 'h-11 w-full rounded-xl border border-line bg-surf px-3 outline-none focus:border-brand';
export const btn = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 font-semibold text-white disabled:opacity-50';
export const btn2 = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-soft px-4 font-semibold text-brand disabled:opacity-50';
export const card = 'overflow-hidden rounded-2xl border border-line bg-surf';

export function Sheet({ title, onClose, children }) {
  useEffect(() => { const f = e => e.key === 'Escape' && onClose(); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 md:items-center" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="max-h-[90dvh] w-full max-w-md overflow-auto rounded-t-3xl bg-surf p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:rounded-3xl">
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-2 hover:bg-soft"><X size={20} /></button></div>
        {children}
      </div>
    </div>
  );
}

export const Switch = ({ on, mixed, onChange, label }) => (
  <button role="switch" aria-checked={mixed ? 'mixed' : on} aria-label={label} onClick={onChange}
    className={`relative h-6 w-10 shrink-0 rounded-full transition ${on || mixed ? 'bg-brand' : 'bg-slate-400'} ${mixed ? 'opacity-60' : ''}`}>
    <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white transition ${on ? 'translate-x-4' : mixed ? 'translate-x-2' : ''}`} />
  </button>
);

export const Select = ({ value, onChange, options, label }) => (
  <span className="relative shrink-0">
    <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}
      className="h-10 appearance-none rounded-xl border border-line bg-surf py-0 pl-3 pr-8 text-sm font-semibold text-ink">
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
    <ChevronDown size={16} className="pointer-events-none absolute right-2 top-3 text-muted" />
  </span>
);

export const Empty = ({ icon: I, text }) => <div className="py-10 text-center text-muted"><I className="mx-auto mb-2 text-brand" size={36} /><b className="text-ink">{text}</b></div>;
export const Dot = ({ on }) => <span className={`inline-block h-2 w-2 rounded-full ${on ? 'bg-ok' : 'bg-slate-400'}`} />;

export const Checkbox = ({ on }) => (
  <span aria-hidden className={`grid h-6 w-6 shrink-0 place-items-center rounded-md border-2 transition ${on ? 'border-brand bg-brand text-white' : 'border-line bg-surf'}`}>{on && <Check size={16} strokeWidth={3} />}</span>
);

/* grey pulsing rows shown while the real rows are on their way */
export const Skeleton = ({ rows = 8 }) => (
  <div className={card + ' divide-y divide-line'} aria-busy="true" aria-label="Loading">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex min-h-14 animate-pulse items-center gap-3 px-3">
        <span className="h-10 w-10 shrink-0 rounded-xl bg-soft" />
        <span className="min-w-0 flex-1 space-y-2"><span className="block h-3.5 w-2/5 rounded bg-soft" /><span className="block h-2.5 w-3/5 rounded bg-soft" /></span>
        <span className="h-6 w-6 shrink-0 rounded-md bg-soft" />
      </div>))}
  </div>
);

/* calls onVisible when it scrolls into view: this is how more rows are shown only when the person scrolls down */
export function Sentinel({ onVisible, disabled }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || disabled || typeof IntersectionObserver === 'undefined') return;
    const o = new IntersectionObserver(e => { if (e[0].isIntersecting) onVisible(); }, { rootMargin: '200px' });
    o.observe(el); return () => o.disconnect();
  }, [onVisible, disabled]);
  return <div ref={ref} className="h-1" />;
}
