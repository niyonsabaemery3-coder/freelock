'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';

export const API = process.env.NEXT_PUBLIC_API || '';
export const wsUrl = () => (API ? API.replace(/^http/, 'ws') : (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host) + '/ws';
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const TK = 'freelock.token', CK = 'freelock.cache.v2', SK = 'freelock.sel.v2', AK = 'freelock.as';
export const getAs = () => { try { return localStorage.getItem(AK) || ''; } catch { return ''; } };
export const setAs = id => { try { id ? localStorage.setItem(AK, id) : localStorage.removeItem(AK); } catch {} location.reload(); };

/* ---- session: the login is saved once on this browser, so you are not asked again (90 days) ---- */
export const getToken = () => { try { return localStorage.getItem(TK) || ''; } catch { return ''; } };
export const setSession = s => { try { localStorage.setItem(TK, s.token); } catch {} };
export const logout = () => { try { localStorage.removeItem(TK); localStorage.removeItem(CK); localStorage.removeItem(SK); localStorage.removeItem(AK); } catch {} location.replace('/login/'); };

export async function api(p, body, method) {
  const tok = getToken(), as = getAs();
  let r;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
  const url = API + '/api' + p + (as ? (p.includes('?') ? '&' : '?') + 'as=' + encodeURIComponent(as) : '');
  try { r = await fetch(url, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal }); }
  catch (e) { throw new Error(e && e.name === 'AbortError' ? 'The server is taking too long to answer. Wait a few seconds and try again (free hosting can need up to 30 seconds to wake up).' : 'Cannot reach the server. Check your internet connection, then reload this page.'); }
  finally { clearTimeout(timer); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && tok && p !== '/auth/login') { logout(); throw new Error('Please log in again'); }
  if (!r.ok) throw new Error(j.error || (r.status === 429 ? 'Too many requests. Wait a minute and try again.' : r.status >= 502 ? 'The server is starting or busy. Wait about 30 seconds and try again.' : r.status >= 500 ? 'The server had a problem. Try again in a moment.' : 'Request failed. Try again.'));
  return j;
}

const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || ''); } catch { return d; } };

/* Account workspace: devices come from the server (one request). The last answer is cached, so the screen appears instantly. */
export function useWorkspace({ requireAuth = true } = {}) {
  const [ready, setReady] = useState(false), [data, setData] = useState({ user: null, global: {}, groups: [], devices: [] }), [selIds, setSelIds] = useState([]), [err, setErr] = useState('');
  useEffect(() => {
    if (!getToken()) {
      if (requireAuth) {
        const next = encodeURIComponent(location.pathname + location.search + location.hash);
        location.replace('/login/?next=' + next);
        return;
      }
      setReady(true); return;
    }
    setData(read(CK, { user: null, groups: [], devices: [] })); setSelIds(read(SK, [])); setReady(true);
  }, [requireAuth]);
  const refresh = useCallback(async () => {
    try { const j = await api('/me'); setData(j); setErr(''); try { localStorage.setItem(CK, JSON.stringify(j)); } catch {} } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => {
    if (!ready || !getToken()) return;
    refresh();
    const t = setInterval(() => { if (!document.hidden) refresh(); }, 6000), v = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', v);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', v); };
  }, [ready, refresh]);
  const list = data.devices, groups = data.groups || [];
  const sel = useMemo(() => { const v = selIds.filter(id => list.some(d => d.devId === id)); return v.length ? v : list[0] ? [list[0].devId] : []; }, [selIds, list]);
  const setSel = ids => { setSelIds(ids); try { localStorage.setItem(SK, JSON.stringify(ids)); } catch {} };
  const toggleDev = id => { const n = sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id]; if (n.length) setSel(n); };
  const toggleGroup = g => {
    const ids = g.ids.filter(i => list.some(d => d.devId === i)); if (!ids.length) return;
    const n = ids.every(i => sel.includes(i)) ? sel.filter(i => !ids.includes(i)) : [...new Set([...sel, ...ids])];
    if (n.length) setSel(n);
  };
  const saveGroups = async gs => { setData(p => ({ ...p, groups: gs })); try { await api('/groups', { groups: gs }, 'PUT'); } catch (e) { setErr(e.message); } };
  return { ready, user: data.user, scope: data.scope || { role: 'owner', perms: { lock: true, remote: true, settings: true } }, latest: data.latest || {}, global: data.global || {}, list, groups, err, refresh, sel, setSel, toggleDev, toggleGroup, saveGroups, selected: list.filter(d => sel.includes(d.devId)) };
}
