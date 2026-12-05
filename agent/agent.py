#!/usr/bin/env python3
"""FreeLock agent - run it on the computer you want to manage.

First run registers the device and prints its Device ID + Secret key.
Nobody can see or control this device until YOU approve each session in the popup.
Usage:  python agent.py --server https://your-app.onrender.com --name "Office PC"
"""
import argparse, asyncio, io, json, os, urllib.request

import mss, psutil, websockets
from PIL import Image
from pynput.keyboard import Controller as Keyboard, Key
from pynput.mouse import Button, Controller as Mouse

mouse, keyboard = Mouse(), Keyboard()
CFG = os.path.expanduser('~/.freelock.json')
HOSTS = r'C:\Windows\System32\drivers\etc\hosts' if os.name == 'nt' else '/etc/hosts'
BEGIN, END = '# FreeLock begin', '# FreeLock end'
BTN = {0: Button.left, 1: Button.middle, 2: Button.right}
KEYS = {'Enter': Key.enter, 'Backspace': Key.backspace, 'Tab': Key.tab, 'Escape': Key.esc, 'ArrowLeft': Key.left, 'ArrowRight': Key.right,
        'ArrowUp': Key.up, 'ArrowDown': Key.down, 'Delete': Key.delete, 'Home': Key.home, 'End': Key.end, 'PageUp': Key.page_up,
        'PageDown': Key.page_down, ' ': Key.space, 'Shift': Key.shift, 'Control': Key.ctrl, 'Alt': Key.alt, 'Meta': Key.cmd}
POLICY = {'apps': [], 'folders': [], 'sites': []}


def setup(server, name):
    if os.path.exists(CFG):
        return json.load(open(CFG))
    req = urllib.request.Request(server.rstrip('/') + '/api/register', json.dumps({'name': name, 'type': 'desktop'}).encode(),
                                 {'Content-Type': 'application/json'})
    cfg = json.load(urllib.request.urlopen(req, timeout=20))
    cfg['server'] = server.rstrip('/')
    with open(CFG, 'w') as f:
        json.dump(cfg, f)
    try: os.chmod(CFG, 0o600)
    except OSError: pass
    print('\n  Device registered. Add it in FreeLock > Devices > Add:\n  Device ID : %s\n  Secret key: %s\n' % (cfg['devId'], cfg['key']))
    return cfg


def ask(msg):
    try:
        import tkinter as tk
        from tkinter import messagebox
        r = tk.Tk(); r.withdraw(); r.attributes('-topmost', True)
        ok = messagebox.askyesno('FreeLock', msg, parent=r); r.destroy()
        return ok
    except Exception:
        return input(msg + ' [y/N] ').strip().lower() == 'y'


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


async def stream(ws, st, mon):
    with mss.mss() as sc:
        while True:
            if st['ok'] and st['n'] > 0:
                shot = sc.grab(mon)
                im = Image.frombytes('RGB', shot.size, shot.bgra, 'raw', 'BGRX')
                im.thumbnail((1280, 1280)); buf = io.BytesIO(); im.save(buf, 'JPEG', quality=55)
                await ws.send(buf.getvalue()); await asyncio.sleep(0.12)
            else:
                await asyncio.sleep(0.3)


def handle(m, mon):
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


async def on_viewers(ws, st, n):
    st['n'] = n
    if n == 0:
        if st['ok']: print('Session ended.')
        st['ok'] = False; return
    if st['ok']:
        await ws.send(json.dumps({'t': 'consent', 'ok': True})); return
    if st.get('asking'): return
    st['asking'] = True
    ok = await asyncio.to_thread(ask, 'Someone with this device\'s ID and secret key wants to VIEW and CONTROL this computer. Allow?')
    st['asking'] = False; st['ok'] = bool(ok) and st['n'] > 0
    print('Session ' + ('APPROVED' if st['ok'] else 'denied'))
    await ws.send(json.dumps({'t': 'consent', 'ok': st['ok']}))


async def run(cfg):
    url = cfg['server'].replace('http', 'ws', 1) + '/ws'
    with mss.mss() as s0: mon = dict(s0.monitors[1])
    asyncio.create_task(guard())
    while True:
        st = {'ok': False, 'n': 0}
        try:
            async with websockets.connect(url, max_size=None, ping_interval=20) as ws:
                await ws.send(json.dumps({'t': 'auth', 'role': 'agent', 'id': cfg['devId'], 'key': cfg['key']}))
                print('Online as %s. Waiting for sessions...' % cfg['devId'])
                task = asyncio.create_task(stream(ws, st, mon))
                try:
                    async for raw in ws:
                        if isinstance(raw, bytes): continue
                        m = json.loads(raw); t = m.get('t')
                        if t == 'policy': apply_policy(m['policy'])
                        elif t == 'viewers': asyncio.create_task(on_viewers(ws, st, m['n']))
                        elif t == 'error': print(m['msg']); return
                        elif st['ok']: handle(m, mon)
                finally:
                    task.cancel(); st.update(ok=False, n=0)
        except (OSError, websockets.WebSocketException) as e:
            print('Connection lost (%s). Retrying in 3s...' % e)
        await asyncio.sleep(3)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--server', default=os.environ.get('FREELOCK_SERVER', 'http://localhost:4000'))
    ap.add_argument('--name', default=os.environ.get('COMPUTERNAME') or (os.uname().nodename if hasattr(os, 'uname') else 'PC'))
    a = ap.parse_args()
    try: asyncio.run(run(setup(a.server, a.name)))
    except KeyboardInterrupt: print('Stopped.')
