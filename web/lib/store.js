'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';

export const API = process.env.NEXT_PUBLIC_API || '';
export const wsUrl = () => (API ? API.replace(/^http/, 'ws') : (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host) + '/ws';
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const K = 'freelock.web.v1', EMPTY = { creds: [], groups: [], sel: [] };

export async function api(p, body, method = 'POST') {
  let r;
  try { r = await fetch(API + '/api' + p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { throw new Error('Cannot reach the server'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}

/* No login: this browser keeps the ID + secret key of every device you added; groups and selection live here too. */
export function useWorkspace() {
  const [s, setS] = useState(EMPTY), [ready, setReady] = useState(false), [list, setList] = useState([]), [err, setErr] = useState('');
  useEffect(() => { try { setS({ ...EMPTY, ...JSON.parse(localStorage.getItem(K) || '{}') }); } catch {} setReady(true); }, []);
  const set = useCallback(f => setS(p => { const n = typeof f === 'function' ? f(p) : f; try { localStorage.setItem(K, JSON.stringify(n)); } catch {} return n; }), []);
  const refresh = useCallback(async () => {
    if (!s.creds.length) { setList([]); return; }
    try { setList((await api('/devices/check', { items: s.creds })).devices); setErr(''); } catch (e) { setErr(e.message); }
  }, [s.creds]);
  useEffect(() => { if (!ready) return; refresh(); const t = setInterval(refresh, 5000); return () => clearInterval(t); }, [ready, refresh]);
  const sel = useMemo(() => { const v = s.sel.filter(id => list.some(d => d.devId === id)); return v.length ? v : list[0] ? [list[0].devId] : []; }, [s.sel, list]);
  const keyOf = id => (s.creds.find(c => c.id === id) || {}).key;
  const setSel = ids => set(p => ({ ...p, sel: ids }));
  const toggleDev = id => { const n = sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]; if (n.length) setSel(n); };
  const toggleGroup = g => {
    const ids = g.ids.filter(i => list.some(d => d.devId === i)); if (!ids.length) return;
    const n = ids.every(i => sel.includes(i)) ? sel.filter(i => !ids.includes(i)) : [...new Set([...sel, ...ids])];
    if (n.length) setSel(n);
  };
  return { s, set, ready, list, err, refresh, sel, keyOf, setSel, toggleDev, toggleGroup, selected: list.filter(d => sel.includes(d.devId)) };
}
