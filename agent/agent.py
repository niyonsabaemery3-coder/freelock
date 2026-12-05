#!/usr/bin/env python3
"""FreeLock agent - the app that runs on the computer you want to manage.

Opens a small window that shows this device's  Device ID  and  Secret key.
 * Someone with ID + Secret key connects directly (like a password).
 * Someone with the ID only sends a request; a popup appears here and YOU press Accept or Deny.
Usage:  python agent.py --server https://your-app.onrender.com [--name "Office PC"] [--nogui] [--minimized]
"""
import argparse, asyncio, io, json, os, queue, socket, sys, threading, urllib.request

import mss, psutil, websockets
from PIL import Image

try:
    from pynput.keyboard import Controller as Keyboard, Key
    from pynput.mouse import Button, Controller as Mouse
    mouse, keyboard = Mouse(), Keyboard()
except Exception as e:  # headless Linux etc.: the screen can still be viewed, input is disabled
    mouse = keyboard = Button = Key = None
    print('Note: mouse/keyboard control unavailable (%s)' % e)

CFG = os.path.expanduser('~/.freelock.json')
HOSTS = r'C:\Windows\System32\drivers\etc\hosts' if os.name == 'nt' else '/etc/hosts'
BEGIN, END = '# FreeLock begin', '# FreeLock end'
POLICY = {'apps': [], 'folders': [], 'sites': []}
LOCK_PORT = 47653
if Key:
    BTN = {0: Button.left, 1: Button.middle, 2: Button.right}
    KEYS = {'Enter': Key.enter, 'Backspace': Key.backspace, 'Tab': Key.tab, 'Escape': Key.esc, 'ArrowLeft': Key.left, 'ArrowRight': Key.right,
            'ArrowUp': Key.up, 'ArrowDown': Key.down, 'Delete': Key.delete, 'Home': Key.home, 'End': Key.end, 'PageUp': Key.page_up,
            'PageDown': Key.page_down, ' ': Key.space, 'Shift': Key.shift, 'Control': Key.ctrl, 'Alt': Key.alt, 'Meta': Key.cmd}


# ---------------------------------------------------------------- config / registration
def load_cfg():
    try:
        return json.load(open(CFG))
    except (OSError, ValueError):
        return None


def save_cfg(cfg):
    with open(CFG, 'w') as f:
        json.dump(cfg, f)
    try: os.chmod(CFG, 0o600)
    except OSError: pass


def register(server, name):
    req = urllib.request.Request(server + '/api/register', json.dumps({'name': name, 'type': 'desktop'}).encode(), {'Content-Type': 'application/json'})
    cfg = json.load(urllib.request.urlopen(req, timeout=20))
    cfg.update(server=server, approve=False)
    save_cfg(cfg)
    return cfg


# ---------------------------------------------------------------- locking (apps + websites)
def apply_sites(sites):
    try:
        txt = open(HOSTS).read(); a = txt.find(BEGIN)
        if a != -1:
            b = txt.find(END, a); txt = txt[:a] + (txt[b + len(END):] if b != -1 else '')
        txt = txt.rstrip() + '\n'
        on = [s['n'] for s in sites if s['on']]
        if on:
            txt += BEGIN + '\n' + ''.join('0.0.0.0 %s\n0.0.0.0 www.%s\n' % (d, d) for d in on) + END + '\n'
        open(HOSTS, 'w').write(txt)
    except PermissionError:
        print('! Run the agent as Administrator/root to block websites')


def apply_policy(p):
    POLICY.update(p)
    apply_sites(POLICY['sites'])
    print('Lock policy updated: %d apps, %d websites' % (sum(a['on'] for a in POLICY['apps']), sum(s['on'] for s in POLICY['sites'])))


async def guard():
    me = os.getpid()
    while True:
        names = {a['n'].lower().removesuffix('.exe') for a in POLICY['apps'] if a['on']}
        if names:
            for p in psutil.process_iter(['name']):
                if p.pid != me and (p.info['name'] or '').lower().removesuffix('.exe') in names:
                    try: p.kill()
                    except Exception: pass
        await asyncio.sleep(2)


# ---------------------------------------------------------------- remote screen + input
async def stream(ws, st, mon):
    with mss.mss() as sc:
        while True:
            if st['n'] > 0:
                shot = sc.grab(mon)
                im = Image.frombytes('RGB', shot.size, shot.bgra, 'raw', 'BGRX')
                im.thumbnail((1280, 1280)); buf = io.BytesIO(); im.save(buf, 'JPEG', quality=55)
                await ws.send(buf.getvalue()); await asyncio.sleep(0.12)
            else:
                await asyncio.sleep(0.3)


def handle(m, mon):
    if mouse is None: return
    t = m.get('t')
    px = lambda: int(mon['left'] + min(1, max(0, float(m.get('x', 0)))) * mon['width'])
    py = lambda: int(mon['top'] + min(1, max(0, float(m.get('y', 0)))) * mon['height'])
    if t == 'move': mouse.position = (px(), py())
    elif t == 'down': mouse.position = (px(), py()); mouse.press(BTN.get(m.get('b', 0), Button.left))
    elif t == 'up': mouse.position = (px(), py()); mouse.release(BTN.get(m.get('b', 0), Button.left))
    elif t == 'wheel':
        dy = float(m.get('dy', 0)); mouse.scroll(0, -(round(dy / 40) or (1 if dy > 0 else -1)))
    elif t == 'key':
        k = str(m.get('k', '')); k = KEYS.get(k, k if len(k) == 1 else None)
        if k is not None:
            try: (keyboard.press if m.get('down') else keyboard.release)(k)
            except Exception: pass
    elif t == 'type': keyboard.type(str(m.get('text', ''))[:200])


# ---------------------------------------------------------------- core (network thread)
class Core:
    """Talks to the server. `ui.emit(kind, *args)` must be thread-safe; the UI calls answer/end/set_approve."""

    def __init__(self, server, name, ui):
        self.server, self.name, self.ui = server, name, ui
        self.cfg = load_cfg()
        if self.cfg and self.cfg.get('server') != server: self.cfg = None   # another server -> new identity
        self.loop = None; self.ws = None; self.st = {'n': 0}

    def start(self):
        threading.Thread(target=lambda: asyncio.run(self.main()), daemon=True).start()

    def _send(self, m):
        if self.loop and self.ws:
            asyncio.run_coroutine_threadsafe(self.ws.send(json.dumps(m)), self.loop)

    def answer(self, rid, ok): self._send({'t': 'answer', 'rid': rid, 'ok': bool(ok)})
    def end(self): self._send({'t': 'end'})

    def set_approve(self, on):
        self.cfg['approve'] = bool(on); save_cfg(self.cfg); self._send({'t': 'cfg', 'approve': bool(on)})

    async def main(self):
        self.loop = asyncio.get_running_loop()
        while not self.cfg:
            try:
                self.cfg = await asyncio.to_thread(register, self.server, self.name)
            except Exception as e:
                self.ui.emit('state', 'error', 'Cannot reach %s - retrying...' % self.server, 0, []); print('Register failed:', e); await asyncio.sleep(4)
        self.ui.emit('creds', self.cfg)
        print('\n  Device ID : %s\n  Secret key: %s\n' % (self.cfg['devId'], self.cfg['key']))
        asyncio.create_task(guard())
        url = self.server.replace('http', 'ws', 1) + '/ws'
        while True:
            self.st = st = {'n': 0}
            try:
                with mss.mss() as s0: mon = dict(s0.monitors[1])
                self.ui.emit('state', 'connecting', 'Connecting...', 0, [])
                async with websockets.connect(url, max_size=None, ping_interval=20) as ws:
                    self.ws = ws
                    await ws.send(json.dumps({'t': 'auth', 'role': 'agent', 'id': self.cfg['devId'], 'key': self.cfg['key'], 'approve': bool(self.cfg.get('approve'))}))
                    self.ui.emit('state', 'online', 'Online - ready for connections', 0, [])
                    task = asyncio.create_task(stream(ws, st, mon))
                    try:
                        async for raw in ws:
                            if isinstance(raw, bytes): continue
                            m = json.loads(raw); t = m.get('t')
                            if t == 'policy': apply_policy(m['policy'])
                            elif t == 'viewers':
                                st['n'] = m['n']
                                self.ui.emit('state', 'busy' if m['n'] else 'online', ('Connected: %s' % ', '.join(m.get('ips') or ['someone'])) if m['n'] else 'Online - ready for connections', m['n'], m.get('ips') or [])
                            elif t == 'request': self.ui.emit('request', m['rid'], m.get('ip', '?'), bool(m.get('keyed')))
                            elif t == 'cancel': self.ui.emit('cancel', m['rid'])
                            elif t == 'error': self.ui.emit('state', 'error', m['msg'], 0, []); print(m['msg']); return
                            elif st['n'] > 0: handle(m, mon)
                    finally:
                        task.cancel(); st['n'] = 0; self.ws = None
            except (OSError, websockets.WebSocketException) as e:
                print('Connection lost (%s). Retrying in 3s...' % e)
                self.ui.emit('state', 'connecting', 'Connection lost - retrying...', 0, [])
            await asyncio.sleep(3)


# ---------------------------------------------------------------- console UI (fallback / --nogui)
class Console:
    def __init__(self): self.core = None

    def emit(self, kind, *a):
        if kind == 'state': print('[%s] %s' % (a[0], a[1]))
        elif kind == 'request':
            rid, ip, keyed = a
            threading.Thread(target=lambda: self.core.answer(rid, input('\n%s wants to VIEW and CONTROL this computer. Accept? [y/N] ' % ip).strip().lower() == 'y'), daemon=True).start()

    def run(self, core):
        self.core = core; core.start()
        try:
            while True: threading.Event().wait(3600)
        except KeyboardInterrupt: print('Stopped.')


# ---------------------------------------------------------------- window UI
class Gui:
    BRAND, BG, INK, MUTED = '#4f46e5', '#f8fafc', '#0f172a', '#64748b'

    def __init__(self, minimized):
        import tkinter as tk
        from tkinter import ttk
        self.tk, self.ttk, self.q, self.popups, self.core, self.key, self.shown = tk, ttk, queue.Queue(), {}, None, '', False
        r = self.root = tk.Tk(); r.title('FreeLock'); r.configure(bg=self.BG); r.geometry('440x470'); r.resizable(False, False)
        r.protocol('WM_DELETE_WINDOW', r.iconify)          # X = keep running in the background (taskbar)
        f = tk.Frame(r, bg=self.BG, padx=22, pady=18); f.pack(fill='both', expand=True)
        tk.Label(f, text='FreeLock', font=('Segoe UI', 20, 'bold'), fg=self.BRAND, bg=self.BG).pack(anchor='w')
        tk.Label(f, text='Give these two to the person who will manage this device.', fg=self.MUTED, bg=self.BG, wraplength=390, justify='left').pack(anchor='w', pady=(0, 12))
        self.id_v, self.key_v, self.st_v = tk.StringVar(value='Registering...'), tk.StringVar(value=''), tk.StringVar(value='Starting...')
        self._field(f, 'Device ID', self.id_v, lambda: self._copy(self.id_v.get()))
        self.kf = self._field(f, 'Secret key', self.key_v, lambda: self._copy(self.key), reveal=True)
        row = tk.Frame(f, bg=self.BG); row.pack(fill='x')
        self.dot = tk.Label(row, text='●', fg='#94a3b8', bg=self.BG, font=('Segoe UI', 14)); self.dot.pack(side='left')
        tk.Label(row, textvariable=self.st_v, bg=self.BG, fg=self.INK, wraplength=300, justify='left').pack(side='left', padx=6)
        self.end_b = tk.Button(row, text='Disconnect', command=lambda: self.core.end(), state='disabled', relief='flat', bg='#fee2e2', fg='#b91c1c'); self.end_b.pack(side='right')
        row.pack_configure(pady=(14, 8))
        self.ask_v = tk.BooleanVar(value=False)
        tk.Checkbutton(f, text='Always ask me to Accept, even when the secret key is used', variable=self.ask_v, command=lambda: self.core.set_approve(self.ask_v.get()),
                       bg=self.BG, fg=self.INK, activebackground=self.BG, wraplength=390, justify='left').pack(anchor='w')
        tk.Label(f, text='ID + Secret key = direct connection.\nID only = a request popup appears here; you press Accept or Deny.', fg=self.MUTED, bg=self.BG, justify='left', wraplength=390).pack(anchor='w', pady=(10, 0))
        bar = tk.Frame(f, bg=self.BG); bar.pack(side='bottom', fill='x')
        tk.Button(bar, text='Hide', command=r.iconify, relief='flat', bg='#e2e8f0').pack(side='left')
        tk.Button(bar, text='Quit FreeLock', command=lambda: os._exit(0), relief='flat', bg='#e2e8f0').pack(side='right')
        if minimized: r.iconify()
        r.after(150, self.poll)

    def _field(self, f, label, var, copy, reveal=False):
        tk = self.tk
        tk.Label(f, text=label, font=('Segoe UI', 9, 'bold'), fg=self.MUTED, bg=self.BG).pack(anchor='w', pady=(6, 2))
        row = tk.Frame(f, bg=self.BG); row.pack(fill='x')
        tk.Label(row, textvariable=var, font=('Consolas', 15, 'bold'), fg=self.INK, bg='white', relief='solid', bd=1, padx=10, pady=6, anchor='w').pack(side='left', fill='x', expand=True)
        if reveal: tk.Button(row, text='Show', width=6, relief='flat', bg='#e2e8f0', command=self._toggle).pack(side='left', padx=(6, 0)); self.show_b = row.winfo_children()[-1]
        tk.Button(row, text='Copy', width=6, relief='flat', bg=self.BRAND, fg='white', command=copy).pack(side='left', padx=(6, 0))

    def _toggle(self):
        self.shown = not self.shown; self.key_v.set(self.key if self.shown else '\u2022' * 4 + '-' + '\u2022' * 4 + '-' + '\u2022' * 4 + '-' + '\u2022' * 4); self.show_b.config(text='Hide' if self.shown else 'Show')

    def _copy(self, t):
        if t: self.root.clipboard_clear(); self.root.clipboard_append(t); self.root.update()

    def emit(self, kind, *a): self.q.put((kind, a))

    def poll(self):
        try:
            while True: self.handle(*self.q.get_nowait())
        except queue.Empty: pass
        self.root.after(150, self.poll)

    def handle(self, kind, a):
        if kind == 'creds':
            self.id_v.set(a[0]['devId']); self.key = a[0]['key']; self.shown = True; self._toggle(); self.ask_v.set(bool(a[0].get('approve')))
        elif kind == 'state':
            s, text, n, _ = a
            self.st_v.set(text); self.dot.config(fg={'online': '#16a34a', 'busy': '#2563eb', 'connecting': '#f59e0b', 'error': '#dc2626'}.get(s, '#94a3b8'))
            self.end_b.config(state='normal' if n else 'disabled')
        elif kind == 'request': self.popup(*a)
        elif kind == 'cancel':
            w = self.popups.pop(a[0], None)
            if w: w.destroy()

    def popup(self, rid, ip, keyed):
        tk = self.tk; w = tk.Toplevel(self.root); self.popups[rid] = w
        w.title('FreeLock - connection request'); w.configure(bg='white'); w.attributes('-topmost', True); w.resizable(False, False)
        tk.Label(w, text='Someone wants to connect', font=('Segoe UI', 14, 'bold'), bg='white', fg=self.INK).pack(padx=24, pady=(18, 4))
        tk.Label(w, text='From %s\nThey will SEE and CONTROL this computer.%s' % (ip, '\n(They used the secret key.)' if keyed else '\n(They only know your Device ID.)'), bg='white', fg=self.MUTED, justify='center').pack(padx=24)
        b = tk.Frame(w, bg='white'); b.pack(pady=16)

        def done(ok):
            if self.popups.pop(rid, None): self.core.answer(rid, ok); w.destroy()
        tk.Button(b, text='Accept', width=10, bg='#16a34a', fg='white', relief='flat', command=lambda: done(True)).pack(side='left', padx=6)
        tk.Button(b, text='Deny', width=10, bg='#e2e8f0', relief='flat', command=lambda: done(False)).pack(side='left', padx=6)
        w.protocol('WM_DELETE_WINDOW', lambda: done(False))
        w.deiconify(); w.lift(); w.focus_force(); w.bell()
        self.root.deiconify() if self.root.state() == 'iconic' else None

    def run(self, core):
        self.core = core; core.start(); self.root.mainloop()


# ---------------------------------------------------------------- main
def single_instance():
    s = socket.socket()
    try: s.bind(('127.0.0.1', LOCK_PORT)); s.listen(1)
    except OSError: return None
    return s


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--server', default=os.environ.get('FREELOCK_SERVER', 'http://localhost:4000'))
    ap.add_argument('--name', default=os.environ.get('COMPUTERNAME') or (os.uname().nodename if hasattr(os, 'uname') else 'PC'))
    ap.add_argument('--nogui', action='store_true'); ap.add_argument('--minimized', action='store_true')
    a = ap.parse_args()
    lock = single_instance()
    if lock is None:
        print('FreeLock is already running on this computer.'); sys.exit(0)
    ui = None
    if not a.nogui:
        try: ui = Gui(a.minimized)
        except Exception as e: print('Window unavailable (%s), using the console.' % e)
    ui = ui or Console()
    ui.run(Core(a.server.rstrip('/'), a.name[:20], ui))
