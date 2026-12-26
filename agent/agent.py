#!/usr/bin/env python3
"""FreeLock agent - the app that runs on the computer you want to manage.

First start: log in with your FreeLock account (email + password, or Google). The computer then joins your account by itself.
 * You (logged in on the website) can lock apps / folders / websites here and open this computer remotely.
 * Locked apps ask for the lock code you set in Settings (PIN or password) before they run.
Usage:  python agent.py --server https://your-app.onrender.com [--name "Office PC"] [--nogui] [--minimized]
"""
import re, tempfile
import argparse, asyncio, base64, hashlib, hmac, io, json, os, queue, socket, subprocess, sys, threading, time, urllib.error, urllib.parse, urllib.request, zlib

import mss, psutil, websockets
from PIL import Image

try:
    from pynput.keyboard import Controller as Keyboard, Key
    from pynput.mouse import Button, Controller as Mouse
    mouse, keyboard = Mouse(), Keyboard()
except Exception as e:  # headless Linux etc.: the screen can still be viewed, input is disabled
    mouse = keyboard = Button = Key = None
    print('Note: mouse/keyboard control unavailable (%s)' % e)

AGENT_VERSION = 21          # raise this number whenever the agent changes: computers then offer "Update now"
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


def http(server, path, body=None, token=None):
    h = {'Content-Type': 'application/json'}
    if token: h['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(server + path, json.dumps(body).encode() if body is not None else None, h)
    try:
        return json.load(urllib.request.urlopen(req, timeout=20))
    except urllib.error.HTTPError as e:
        try: msg = json.load(e).get('error')
        except Exception: msg = None
        raise Exception(msg or 'Server error %s' % e.code)
    except OSError:
        raise Exception('Cannot reach the server')


def register(server, name, token):
    cfg = http(server, '/api/register', {'name': name, 'type': 'desktop'}, token)   # token = your login -> the device joins your account
    cfg.update(server=server, approve=False)
    return cfg


_FAIL = {'n': 0, 'until': 0.0}
def try_code(code, err=None):
    """A full attempt: 5 wrong tries = wait 30 seconds (stops someone trying every code)."""
    now = time.time()
    if now < _FAIL['until']:
        if err is not None: err.set('Too many tries. Wait %d s' % (_FAIL['until'] - now + 1))
        return False
    if check_code(code): _FAIL['n'] = 0; return True
    _FAIL['n'] += 1
    if _FAIL['n'] >= 5: _FAIL['n'] = 0; _FAIL['until'] = now + 30
    if err is not None: err.set('Too many tries. Wait 30 s' if _FAIL['until'] > now else 'Wrong code')
    return False


def check_code(code):
    lk = POLICY.get('lock')
    if not lk: return True
    h = hashlib.pbkdf2_hmac('sha256', str(code).encode(), lk['salt'].encode(), int(lk.get('iter', 20000)), 32).hex()
    return hmac.compare_digest(h, lk['hash'])


# ---------------------------------------------------------------- locking (apps + websites)
BLOCK_PAGE = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Closed</title><body style="font:20px system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#0b1220;color:#fff;text-align:center"><div><div style="font-size:54px">&#128274;</div><b>This website has been closed</b><p style="font-size:15px;color:#a3aec6">Locked by FreeLock</p></div>'.encode()
_blocker = None


def start_block_page():
    """Locked websites point to this computer, where this tiny page says they are closed (plain http sites; https sites just fail to load)."""
    global _blocker
    if _blocker: return
    import http.server

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(h):
            h.send_response(200); h.send_header('Content-Type', 'text/html; charset=utf-8'); h.send_header('Content-Length', str(len(BLOCK_PAGE))); h.end_headers(); h.wfile.write(BLOCK_PAGE)
        def log_message(h, *a): pass
    try:
        _blocker = http.server.ThreadingHTTPServer(('127.0.0.1', 80), H)
        threading.Thread(target=_blocker.serve_forever, daemon=True).start()
    except OSError: pass


def apply_sites(sites):
    try:
        txt = open(HOSTS).read(); a = txt.find(BEGIN)
        if a != -1:
            b = txt.find(END, a); txt = txt[:a] + (txt[b + len(END):] if b != -1 else '')
        txt = txt.rstrip() + '\n'
        on = [s['n'] for s in sites if s['on'] and not temp_on('sites', s['n'])]
        if on:
            txt += BEGIN + '\n' + ''.join('127.0.0.1 %s\n127.0.0.1 www.%s\n' % (d, d) for d in on) + END + '\n'; start_block_page()
        open(HOSTS, 'w').write(txt)
    except PermissionError:
        print('! Run the agent as Administrator/root to block websites')


FSTATE = os.path.expanduser('~/.freelock-folders.json')
ALLOWED = set()
TEMP = {}          # (kind, name) -> time until the manager opened it


def temp_on(kind, n): return TEMP.get((kind, n.lower()), 0) > time.time()


def folder_path(n):
    """The folder/file as typed or pasted on the website: quotes (\"Copy as path\"), %VARIABLES%, ~ and a trailing slash are fine."""
    n = os.path.expandvars(os.path.expanduser(str(n).strip().strip('"\'').strip()))
    p = n if os.path.isabs(n) else os.path.join(os.path.expanduser('~'), n)
    return os.path.normpath(p)


def lock_folder(path, st):
    """Hard lock (nothing can open it, no question asked): used for files, for Linux/macOS, and when no lock code / window is available to ask."""
    if not os.path.exists(path): return
    if os.name == 'nt': subprocess.run(['icacls', path, '/deny', '*S-1-1-0:' + ('(OI)(CI)(RX)' if os.path.isdir(path) else '(RX)')], capture_output=True)
    else:
        st[path] = os.stat(path).st_mode & 0o7777; os.chmod(path, 0)


def unlock_folder(path, st):
    if os.name == 'nt': subprocess.run(['icacls', path, '/remove:d', '*S-1-1-0'], capture_output=True)
    elif path in st:
        try: os.chmod(path, st[path])
        except OSError: pass


def under(path, root):
    """Is `path` the folder `root` or inside it? (Windows paths are not case sensitive.)"""
    a, b = os.path.normcase(os.path.normpath(path)).rstrip('\\/'), os.path.normcase(os.path.normpath(root)).rstrip('\\/')
    return a == b or a.startswith(b + os.sep)


PS_WATCH = r"""
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
$ctl = $env:FL_CTL; $sh = New-Object -ComObject Shell.Application
$closed = @(); $stamp = 0; $last = ''; $beat = 0
while ($true) {
  try {
    $t = (Get-Item -LiteralPath $ctl).LastWriteTimeUtc.Ticks
    if ($t -ne $stamp) { $stamp = $t; $closed = @((Get-Content -LiteralPath $ctl -Raw -Encoding UTF8 | ConvertFrom-Json) | ForEach-Object { ([string]$_).TrimEnd('\').ToLower() }) }
  } catch {}
  $open = @()
  foreach ($w in @($sh.Windows())) {
    try {
      $p = [string]$w.Document.Folder.Self.Path
      if (-not $p -or $p.StartsWith('::')) { continue }
      $k = $p.TrimEnd('\').ToLower(); $hit = $false
      foreach ($c in $closed) { if ($c -and ($k -eq $c -or $k.StartsWith($c + '\'))) { $hit = $true; break } }
      if ($hit) { $w.Navigate2('shell:MyComputerFolder'); Say @{ hit = $p } } else { $open += $p }
    } catch {}
  }
  $sig = ($open -join '|')
  if ($sig -ne $last -or ([Environment]::TickCount - $beat) -gt 2000) { $last = $sig; $beat = [Environment]::TickCount; Say @{ w = @($open) } }
  Start-Sleep -Milliseconds 250
}
"""

PS_HELLO = r"""
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
  function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
  [void][Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  [void][Windows.Security.Credentials.UI.UserConsentVerifierAvailability, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  [void][Windows.Security.Credentials.UI.UserConsentVerificationResult, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $a = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
  if ($env:FL_MODE -eq 'check') { Write-Output "A:$a"; exit }
  if ("$a" -ne 'Available') { Write-Output "NA:$a"; exit }
  $r = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($env:FL_MSG)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
  Write-Output "R:$r"
} catch { Write-Output "E:$($_.Exception.Message)" }
"""


def hello(mode, msg=''):
    """Windows Hello (the fingerprint / face / PIN this PC already uses to sign in). mode 'check': is it set up? mode 'ask': did the person pass it?"""
    if os.name != 'nt': return False
    import tempfile
    f = os.path.join(tempfile.gettempdir(), 'freelock-hello.ps1')
    try:
        with open(f, 'w', encoding='utf-8-sig') as fh: fh.write(PS_HELLO)
        r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], capture_output=True, timeout=120 if mode == 'ask' else 25,
                           creationflags=0x08000000, env=dict(os.environ, FL_MODE=mode, FL_MSG=msg or 'FreeLock'))
        out = r.stdout.decode('utf-8', 'replace')
    except Exception: return False
    return ('A:Available' in out) if mode == 'check' else ('R:Verified' in out)


class ExplorerGate:
    """Windows: a locked folder that someone opens in File Explorer is closed at once and the person is asked for the lock code (or Windows Hello).
    The right answer opens the folder again and keeps it open until nobody has been inside it for the \"ask again\" time chosen on the website.
    One PowerShell process watches the Explorer windows (a few times per second) and tells us when one enters a locked folder."""
    WIN = os.name == 'nt'

    def __init__(self):
        self.core, self.locked, self.until, self.asking, self.last = None, set(), {}, set(), None
        self.ctl = os.path.join(os.path.expanduser('~'), '.freelock-closed.json')
        self.mu = threading.Lock()

    def usable(self):
        """Needs Windows, the window UI (to ask) and a lock code (to check). Otherwise folders get the hard lock instead."""
        return bool(self.WIN and self.core is not None and getattr(self.core.ui, 'can_prompt', False) and POLICY.get('lock'))

    def relock(self):
        try: return max(0, min(3600, int((POLICY.get('lock') or {}).get('relock', 15))))
        except (TypeError, ValueError): return 15

    def closed(self):
        now = time.time()
        return sorted(p for p in self.locked if self.until.get(p, 0) <= now)

    def push(self):
        with self.mu:
            c = self.closed()
            if c == self.last: return
            self.last = c
            try:
                tmp = self.ctl + '.tmp'
                with open(tmp, 'w') as f: json.dump(c, f)         # ASCII (\uXXXX escapes): PowerShell reads it back exactly
                os.replace(tmp, self.ctl)
            except OSError as e: print('Folder gate: cannot write', e)

    def set_locked(self, paths):
        self.locked = set(paths)
        for p in list(self.until):
            if p not in self.locked: self.until.pop(p, None)
        self.push()

    def allow(self, root):
        self.until[root] = time.time() + self.relock(); self.push()

    def root_of(self, path):
        best = None
        for r in self.locked:
            if under(path, r) and (best is None or len(r) > len(best)): best = r
        return best

    def seen(self, windows):
        """Explorer windows that are open right now: a folder someone is looking at stays open (the clock starts when the last window leaves it)."""
        now = time.time()
        for r in self.locked:
            if self.until.get(r, 0) > now and any(under(w, r) for w in windows): self.until[r] = now + self.relock()

    def hit(self, path):
        root = self.root_of(path)
        if not root or root in self.asking or self.core is None or self.core.loop is None: return
        self.asking.add(root)
        fut = asyncio.run_coroutine_threadsafe(self.core.ask_folder(root, path), self.core.loop)
        fut.add_done_callback(lambda f: self.asking.discard(root))

    def handle_line(self, line):
        try: m = json.loads(line)
        except ValueError: return
        if 'hit' in m: self.hit(str(m['hit']))
        elif 'w' in m: self.seen([str(x) for x in (m['w'] if isinstance(m['w'], list) else [m['w']])])

    def run(self):
        import tempfile
        script = os.path.join(tempfile.gettempdir(), 'freelock-watch.ps1')
        with open(script, 'w', encoding='utf-8-sig') as fh: fh.write(PS_WATCH)
        self.push()
        while True:
            try:
                pr = subprocess.Popen(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                      creationflags=0x08000000, env=dict(os.environ, FL_CTL=self.ctl))
                for raw in pr.stdout: self.handle_line(raw.decode('utf-8', 'replace').strip())
            except Exception as e: print('Folder gate stopped:', e)
            time.sleep(3)                                      # PowerShell ended (or was killed): start it again

    def start(self, core):
        self.core = core
        if not self.WIN: return
        threading.Thread(target=self.run, daemon=True).start()
        def tick():
            while True: time.sleep(1); self.push()          # the \"ask again\" time ran out: the folder closes again
        threading.Thread(target=tick, daemon=True).start()


GATE = ExplorerGate()


def apply_folders(folders):
    try: st = json.load(open(FSTATE))
    except (OSError, ValueError): st = {'on': [], 'modes': {}}
    wanted = {folder_path(f['n']) for f in folders if f['on'] and not temp_on('folders', f['n'])}
    gate = {p for p in wanted if GATE.usable() and os.path.isdir(p)}       # folders: ask in File Explorer. Files (and no lock code / no window): hard lock.
    want, have = wanted - gate, set(st['on'])
    for p in want - have:
        try: lock_folder(p, st['modes'])
        except Exception as e: print('Folder lock failed:', p, e)
    for p in have - want:
        try: unlock_folder(p, st['modes'])
        except Exception as e: print('Folder unlock failed:', p, e)
    st['on'] = sorted(want)
    try: json.dump(st, open(FSTATE, 'w'))
    except OSError: pass
    GATE.set_locked(gate)


def remove_self():
    """Uninstalls FreeLock only: releases its locks, removes its autostart and shortcuts, then deletes its install folder."""
    import shutil
    apply_sites([]); apply_folders([])
    home = os.path.expanduser('~')
    if os.name == 'nt':
        d = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'FreeLock')
        subprocess.run(['schtasks', '/delete', '/f', '/tn', 'FreeLock'], capture_output=True)
        subprocess.run(['powershell', '-NoProfile', '-Command', "foreach($f in 'Desktop','Startup','Programs'){Remove-Item (Join-Path ([Environment]::GetFolderPath($f)) 'FreeLock.lnk') -ErrorAction SilentlyContinue}"], capture_output=True)
    else:
        d = os.path.join(home, '.freelock-app')
        for f in ('.config/autostart/freelock.desktop', '.local/share/applications/freelock.desktop'):
            try: os.remove(os.path.join(home, f))
            except OSError: pass
    for f in (CFG, FSTATE):
        try: os.remove(f)
        except OSError: pass
    if os.path.basename(d).lower() in ('freelock', '.freelock-app') and os.path.isdir(d):
        if os.name == 'nt':   # the running program cannot delete itself: a helper does it a few seconds later
            subprocess.Popen('cmd /c ping -n 6 127.0.0.1 >nul & rmdir /s /q "%s"' % d, cwd=home, creationflags=0x08000000)
        else: shutil.rmtree(d, ignore_errors=True)


def apply_policy(p):
    POLICY.update(p)
    apply_sites(POLICY['sites'])
    threading.Thread(target=apply_folders, args=(POLICY['folders'],), daemon=True).start()
    print('Lock policy updated: %d apps, %d folders, %d websites%s' % (sum(a['on'] for a in POLICY['apps']), sum(f['on'] for f in POLICY['folders']), sum(x['on'] for x in POLICY['sites']), ', lock code set' if POLICY.get('lock') else ''))


def app_proc(a):
    """What to watch for: the program's file name (e.g. msedge) when the device told us, otherwise the app name."""
    p = (a.get('p') or '').replace('\\', '/').rsplit('/', 1)[-1]
    return (p or a['n']).lower().removesuffix('.exe')


def procs_named(name):
    for p in psutil.process_iter(['name']):
        if (p.info['name'] or '').lower().removesuffix('.exe') == name: yield p


def prot_report():
    """Tells the website whether locking really works on this computer (websites and folders need administrator / root rights)."""
    issues = []
    try:
        import ctypes
        admin = (ctypes.windll.shell32.IsUserAnAdmin() != 0) if os.name == 'nt' else (os.geteuid() == 0)
    except Exception: admin = False
    if not admin: issues.append('Not running as administrator: website and folder locks may not work')
    if not POLICY.get('lock'): issues.append('No lock code set')
    return {'t': 'prot', 'kind': 'agent', 'ver': AGENT_VERSION, 'ok': admin and not any(i.startswith('No lock') for i in issues), 'issues': issues}


async def guard(core):
    """A locked app that starts is paused at once. With a lock code set, a window asks for it: right code = it continues, otherwise it is closed."""
    me, asking, prev = os.getpid(), set(), ()
    while True:
        sig = tuple(sorted(k for k, v in TEMP.items() if v > time.time()))
        if sig != prev:                       # a manager "open for a while" started or ended: apply websites + folders again
            prev = sig; apply_sites(POLICY['sites']); threading.Thread(target=apply_folders, args=(POLICY['folders'],), daemon=True).start()
        shown = {app_proc(a): a['n'] for a in POLICY['apps'] if a['on'] and not temp_on('apps', a['n'])}; names = set(shown)
        running = set()
        for n in names:
            for p in procs_named(n):
                if p.pid == me: continue
                running.add(n)
                if n in ALLOWED: continue
                if POLICY.get('lock') and core.ui.can_prompt:
                    try: p.suspend()
                    except Exception: pass
                    if n not in asking: asking.add(n); asyncio.create_task(core.ask_code(n, asking, shown[n]))
                elif n not in asking:
                    try: p.kill()
                    except Exception: pass
        ALLOWED.intersection_update(running)      # once the app is fully closed it is locked again
        await asyncio.sleep(1.5)


APPS_CACHE = os.path.expanduser('~/.freelock-apps.json')
PS_APPS = r"""
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
function Icon-B64($bmp) { $o = New-Object Drawing.Bitmap 32, 32; $g = [Drawing.Graphics]::FromImage($o); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($bmp, 0, 0, 32, 32); $g.Dispose(); $m = New-Object IO.MemoryStream; $o.Save($m, [Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($m.ToArray()) }
$out = @{}
$sh = New-Object -ComObject WScript.Shell
$roots = @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs")
foreach ($f in (Get-ChildItem $roots -Recurse -Filter *.lnk)) {
  $t = $sh.CreateShortcut($f.FullName).TargetPath
  if ($t -and $t -match '\.exe$' -and (Test-Path $t) -and $f.BaseName -notmatch 'uninstall|readme|help') {
    $k = $f.BaseName.ToLower()
    if (-not $out.ContainsKey($k)) { $ic = ''; if ($env:FL_ICONS -eq '1') { try { $ic = Icon-B64 ([Drawing.Icon]::ExtractAssociatedIcon($t).ToBitmap()) } catch {} }; $out[$k] = @{ n = $f.BaseName; p = $t; i = $ic } }
  }
}
$pkgs = @{}; foreach ($pk in (Get-AppxPackage)) { $pkgs[$pk.PackageFamilyName] = $pk }      # asked once (asking for every app was what made the scan so slow)
foreach ($a in (Get-StartApps)) {
  $k = $a.Name.ToLower(); if ($out.ContainsKey($k) -or $a.AppID -notmatch '!') { continue }
  $fam = $a.AppID.Split('!')[0]; $pkg = $pkgs[$fam]
  $exe = ''; $ic = ''
  if ($pkg) {
    try {
      $mf = [xml](Get-Content (Join-Path $pkg.InstallLocation 'AppxManifest.xml'))
      $ap = @($mf.Package.Applications.Application)[0]; $exe = [string]$ap.Executable
      $logo = [string]$ap.VisualElements.Square44x44Logo
      if ($logo -and $env:FL_ICONS -eq '1') {
        $dir = Split-Path (Join-Path $pkg.InstallLocation $logo); $base = [IO.Path]::GetFileNameWithoutExtension($logo)
        $png = Get-ChildItem $dir -Filter "$base*.png" | Where-Object { $_.Name -notmatch 'altform-lightunplated|contrast' } | Sort-Object Length -Descending | Select-Object -First 1
        if ($png) { $ic = Icon-B64 ([Drawing.Image]::FromFile($png.FullName)) }
      }
    } catch {}
  }
  $out[$k] = @{ n = $a.Name; p = $exe; i = $ic }
}
$json = @($out.Values | Sort-Object { $_.n }) | ConvertTo-Json -Compress -Depth 3
if (-not $json) { $json = '[]' }
[IO.File]::WriteAllText($env:FL_OUT, $json, (New-Object Text.UTF8Encoding($false)))
"""


def windows_apps(icons):
    """Installed apps of this PC, like the Start menu shows them (classic programs + Microsoft Store apps), each with its real icon."""
    import tempfile
    f = os.path.join(tempfile.gettempdir(), 'freelock-apps.ps1')
    with open(f, 'w', encoding='utf-8-sig') as fh: fh.write(PS_APPS)
    outf = os.path.join(tempfile.gettempdir(), 'freelock-apps.json')
    try: os.remove(outf)
    except OSError: pass
    r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], capture_output=True, timeout=300, creationflags=0x08000000, env=dict(os.environ, FL_ICONS='1' if icons else '0', FL_OUT=outf))
    if not os.path.exists(outf): raise RuntimeError('PowerShell did not give the app list (%s)' % (r.stderr.decode('utf-8', 'replace').strip()[:120] or 'exit code %s' % r.returncode))
    data = json.load(open(outf, encoding='utf-8-sig')) or []
    return [{'n': a['n'], 'p': a.get('p') or '', 'i': a.get('i') or ''} for a in (data if isinstance(data, list) else [data]) if a and a.get('n')]


def proc_apps():
    """Fallback when the Start menu cannot be read: the programs that are running now (no icons)."""
    skip = {'system', 'registry', 'svchost', 'csrss', 'smss', 'wininit', 'services', 'lsass', 'dwm', 'conhost', 'fontdrvhost', 'memcompression', 'system idle process', 'runtimebroker', 'python', 'pythonw', 'freelock'}
    apps = {}
    for p in psutil.process_iter(['name', 'exe']):
        n = (p.info['name'] or '').removesuffix('.exe')
        if n and p.info['exe'] and n.lower() not in skip: apps[n.lower()] = {'n': n, 'p': p.info['exe'], 'i': ''}
    return list(apps.values())


def friendly(e):
    """A short sentence that tells the person what to do."""
    t = str(e)
    if isinstance(e, subprocess.TimeoutExpired): return 'Reading the apps took too long. Close heavy programs, then press Scan again on the website.'
    if isinstance(e, FileNotFoundError) and 'powershell' in t.lower(): return 'PowerShell was not found on this PC. Install/repair Windows PowerShell, then restart FreeLock.'
    if isinstance(e, PermissionError): return 'Windows refused access. Close FreeLock and open it again with "Run as administrator".'
    return (t or e.__class__.__name__)[:160]


def unix_apps():
    apps = []
    if sys.platform == 'darwin':
        for d in ('/Applications', os.path.expanduser('~/Applications')):
            try: names = os.listdir(d)
            except OSError: continue
            for n in names:
                if not n.endswith('.app'): continue
                icon = ''
                try:
                    import plistlib
                    pl = plistlib.load(open(os.path.join(d, n, 'Contents', 'Info.plist'), 'rb')); ic = pl.get('CFBundleIconFile', '')
                    ic = ic if ic.endswith('.icns') else ic + '.icns'
                    im = Image.open(os.path.join(d, n, 'Contents', 'Resources', ic)); im.thumbnail((32, 32)); b = io.BytesIO(); im.save(b, 'PNG'); icon = base64.b64encode(b.getvalue()).decode()
                except Exception: pass
                apps.append({'n': n[:-4], 'p': n[:-4], 'i': icon})
    else:
        import configparser, glob
        for f in glob.glob('/usr/share/applications/*.desktop') + glob.glob(os.path.expanduser('~/.local/share/applications/*.desktop')):
            try:
                c = configparser.ConfigParser(interpolation=None, strict=False); c.read(f, encoding='utf-8'); e = c['Desktop Entry']
                if e.get('NoDisplay', 'false') == 'true' or e.get('Type') != 'Application': continue
                exe = os.path.basename((e.get('Exec', '').split() or [''])[0]); icon = ''
                for pat in ('/usr/share/icons/hicolor/48x48/apps/%s.png', '/usr/share/icons/hicolor/32x32/apps/%s.png', '/usr/share/pixmaps/%s.png'):
                    if os.path.exists(pat % e.get('Icon', '')):
                        im = Image.open(pat % e.get('Icon', '')); im.thumbnail((32, 32)); b = io.BytesIO(); im.save(b, 'PNG'); icon = base64.b64encode(b.getvalue()).decode(); break
                apps.append({'n': e['Name'], 'p': exe, 'i': icon})
            except Exception: pass
    return apps


def load_apps():
    try:
        c = json.load(open(APPS_CACHE))
        if c.get('apps'): return c['apps']
    except (OSError, ValueError): pass
    return None


WARN = ['']


def scan_apps(icons=True, known=None):
    WARN[0] = ''
    try: apps = windows_apps(icons) if os.name == 'nt' else unix_apps()
    except Exception as e:
        WARN[0] = 'Could not read the installed apps (%s). Showing the running programs instead.' % friendly(e); apps = []
    if not apps:
        if not WARN[0]: WARN[0] = 'No installed apps were found. Showing the running programs instead.'
        apps = proc_apps()
    have = {a['n'].lower(): a.get('i', '') for a in (known or [])}
    seen, out = set(), []
    for a in sorted(apps, key=lambda x: x['n'].lower()):
        if a['n'].lower() not in seen:
            seen.add(a['n'].lower()); a['i'] = a.get('i') or have.get(a['n'].lower(), ''); out.append(a)
    out = out[:600]
    try: json.dump({'apps': out}, open(APPS_CACHE, 'w'))
    except OSError: pass
    return out


def inventory(icons=True, known=None):
    home = os.path.expanduser('~')
    try: folders = sorted(d for d in os.listdir(home) if not d.startswith('.') and os.path.isdir(os.path.join(home, d)))[:100]
    except OSError: folders = []
    return {'t': 'inventory', 'apps': scan_apps(icons, known), 'folders': folders}


# ---------------------------------------------------------------- remote screen + input
LEVELS = [(1280, 55), (1100, 50), (900, 45), (720, 40), (560, 35)]     # (largest side, JPEG quality): the stream steps down when the network is slow and up again when it is fast


def grab_jpeg(sc, mon, size=1100, quality=50):
    shot = sc.grab(mon)
    crc = zlib.adler32(shot.raw)
    im = Image.frombytes('RGB', shot.size, shot.bgra, 'raw', 'BGRX')
    k = max(im.size) / size
    if k > 1: im = im.resize((int(im.width / k), int(im.height / k)), Image.BILINEAR, reducing_gap=2.0)
    buf = io.BytesIO(); im.save(buf, 'JPEG', quality=quality)
    return crc, buf.getvalue()


def on_ack(st):
    """The viewer drew a frame: that tells how long a frame takes to arrive, and the quality follows it."""
    st['inflight'] = max(0, st.get('inflight', 0) - 1)
    t = st.get('times') or []
    if not t: return
    rtt = time.time() - t.pop(0)
    if rtt > 0.25: st['lvl'] = min(len(LEVELS) - 1, st.get('lvl', 1) + 1); st['good'] = 0
    elif rtt < 0.09:
        st['good'] = st.get('good', 0) + 1
        if st['good'] >= 30: st['lvl'] = max(0, st.get('lvl', 1) - 1); st['good'] = 0


# ---------------------------------------------------------------- one app only: find its window (Windows)
def list_windows():
    """[(handle, title, exe)] of the visible top-level windows."""
    if os.name != 'nt': return []
    import ctypes
    from ctypes import wintypes
    u, found = ctypes.windll.user32, []
    def each(h, _):
        n = u.GetWindowTextLengthW(wintypes.HWND(h))
        if n and u.IsWindowVisible(wintypes.HWND(h)):
            buf = ctypes.create_unicode_buffer(n + 1); u.GetWindowTextW(wintypes.HWND(h), buf, n + 1)
            pid = wintypes.DWORD(); u.GetWindowThreadProcessId(wintypes.HWND(h), ctypes.byref(pid))
            try: exe = psutil.Process(pid.value).name().lower()
            except Exception: exe = ''
            if buf.value != 'Program Manager' and pid.value != os.getpid(): found.append((h, buf.value, exe))
        return True
    u.EnumWindows(ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(each), 0)
    return found


def find_window(n, p, before):
    """Waits up to 12 s for the app's window: by program name or title, else the new window that appeared."""
    exe = os.path.basename(p or '').lower()
    name = n.lower()
    for i in range(48):
        wins = list_windows()
        for h, title, e in wins:
            if (exe.endswith('.exe') and e == exe) or name in title.lower(): return h
        if i >= 8:
            for h, title, e in wins:
                if h not in before: return h
        time.sleep(0.25)
    return None


def bring_front(h):
    import ctypes
    from ctypes import wintypes
    u, w = ctypes.windll.user32, wintypes.HWND(h)
    u.ShowWindow(w, 9 if u.IsIconic(w) else 5)
    u.keybd_event(0x12, 0, 0, 0); u.keybd_event(0x12, 0, 2, 0)      # Windows only lets the foreground change after a key press
    u.SetForegroundWindow(w)


def window_area(h):
    """The window's rectangle, in the same shape as an mss monitor. None when it is closed or minimized."""
    import ctypes
    from ctypes import wintypes
    u, w = ctypes.windll.user32, wintypes.HWND(h)
    if not u.IsWindow(w) or u.IsIconic(w): return None
    r = wintypes.RECT()
    if ctypes.windll.dwmapi.DwmGetWindowAttribute(w, 9, ctypes.byref(r), ctypes.sizeof(r)) != 0: u.GetWindowRect(w, ctypes.byref(r))
    if r.right - r.left < 50 or r.bottom - r.top < 50: return None
    return {'left': r.left, 'top': r.top, 'width': r.right - r.left, 'height': r.bottom - r.top}


# ---------------------------------------------------------------- one app only: its own isolated Windows desktop
VK = {'Enter': 0x0D, 'Backspace': 0x08, 'Tab': 0x09, 'Escape': 0x1B, 'ArrowLeft': 0x25, 'ArrowUp': 0x26, 'ArrowRight': 0x27, 'ArrowDown': 0x28,
      'Delete': 0x2E, 'Home': 0x24, 'End': 0x23, 'PageUp': 0x21, 'PageDown': 0x22, ' ': 0x20, 'Shift': 0x10, 'Control': 0x11, 'Alt': 0x12, 'Meta': 0x5B}


# chromium browsers and most Electron apps (Discord, Slack, Teams, VS Code...) are single-instance by default and
# ignore a second launch, and some fail to draw at all off the one interactive desktop until GPU use is turned off.
# A fresh, separate profile forces a real second copy on the isolated desktop instead of just waking the existing one.
_CHROMIUM = {'chrome.exe', 'msedge.exe', 'brave.exe', 'vivaldi.exe', 'opera.exe', 'discord.exe', 'slack.exe', 'code.exe', 'teams.exe', 'whatsapp.exe'}


def solo_launch_args(exe, args, no_gpu=False):
    base = os.path.basename(exe).lower()
    prof = tempfile.mkdtemp(prefix='fl_')
    if base == 'firefox.exe': extra = ' -no-remote -profile "%s"' % prof + (' -safe-mode' if no_gpu else '')
    elif base in _CHROMIUM: extra = ' --user-data-dir="%s" --no-first-run' % prof + (' --disable-gpu --disable-gpu-compositing --use-gl=swiftshader' if no_gpu else ' --disable-gpu-sandbox')
    else: extra = ''
    return (args or '') + extra


def _permissive_sa():
    """A NULL DACL (allow-everyone) security descriptor, so a sandboxed app's helper/GPU processes can always open
    this desktop too -- the default one from CreateDesktop(None) can be too narrow for multi-process apps."""
    import ctypes
    from ctypes import wintypes
    adv = ctypes.windll.advapi32

    class SECURITY_ATTRIBUTES(ctypes.Structure):
        _fields_ = [('nLength', wintypes.DWORD), ('lpSecurityDescriptor', ctypes.c_void_p), ('bInheritHandle', wintypes.BOOL)]
    sd = ctypes.create_string_buffer(64)
    adv.InitializeSecurityDescriptor(ctypes.byref(sd), 1)
    adv.SetSecurityDescriptorDacl(ctypes.byref(sd), True, None, False)
    sa = SECURITY_ATTRIBUTES(); sa.nLength = ctypes.sizeof(sa); sa.lpSecurityDescriptor = ctypes.cast(sd, ctypes.c_void_p); sa.bInheritHandle = True
    return sa, sd   # sd must stay alive as long as sa is used


def _winsta_name():
    import ctypes
    from ctypes import wintypes
    u = ctypes.windll.user32
    h = u.GetProcessWindowStation()
    buf = ctypes.create_unicode_buffer(256); n = wintypes.DWORD()
    u.GetUserObjectInformationW(h, 2, buf, 256, ctypes.byref(n))     # UOI_NAME = 2
    return buf.value


def enum_desktop_windows(hdesk):
    import ctypes
    from ctypes import wintypes
    found = []
    def cb(h, _):
        if ctypes.windll.user32.IsWindowVisible(wintypes.HWND(h)): found.append(h)
        return True
    ctypes.windll.user32.EnumDesktopWindows(wintypes.HDESK(hdesk), ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(cb), 0)
    return found


def top_window(hdesk):
    import ctypes
    wins = enum_desktop_windows(hdesk)
    for h in wins:
        if ctypes.windll.user32.GetWindowTextLengthW(h): return h
    return wins[0] if wins else None


def grab_desktop_pixels(w, h):
    """Call only from the thread that already attached itself to the target desktop (see SoloApp)."""
    import ctypes
    from ctypes import wintypes
    u, gdi = ctypes.windll.user32, ctypes.windll.gdi32
    hdc = u.GetDC(0)
    mem = gdi.CreateCompatibleDC(hdc); bmp = gdi.CreateCompatibleBitmap(hdc, w, h)
    gdi.SelectObject(mem, bmp); gdi.BitBlt(mem, 0, 0, w, h, hdc, 0, 0, 0x00CC0020)   # SRCCOPY

    class BMI(ctypes.Structure):
        _fields_ = [('biSize', wintypes.DWORD), ('biWidth', wintypes.LONG), ('biHeight', wintypes.LONG), ('biPlanes', wintypes.WORD),
                    ('biBitCount', wintypes.WORD), ('biCompression', wintypes.DWORD), ('biSizeImage', wintypes.DWORD),
                    ('biXPelsPerMeter', wintypes.LONG), ('biYPelsPerMeter', wintypes.LONG), ('biClrUsed', wintypes.DWORD), ('biClrImportant', wintypes.DWORD)]
    bmi = BMI(); bmi.biSize = ctypes.sizeof(bmi); bmi.biWidth = w; bmi.biHeight = -h; bmi.biPlanes = 1; bmi.biBitCount = 32; bmi.biCompression = 0
    buf = (ctypes.c_ubyte * (w * h * 4))()
    gdi.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(bmi), 0)
    gdi.DeleteObject(bmp); gdi.DeleteDC(mem); u.ReleaseDC(0, hdc)
    return Image.frombuffer('RGB', (w, h), bytes(buf), 'raw', 'BGRX', 0, 1)


def solo_input(hwnd, m, size):
    import ctypes
    u = ctypes.windll.user32
    t = m.get('t'); lp = lambda x, y: (y << 16) | (x & 0xFFFF)
    if t in ('move', 'down', 'up'):
        x = int(min(1, max(0, float(m.get('x', 0)))) * size[0]); y = int(min(1, max(0, float(m.get('y', 0)))) * size[1])
        if t == 'move': u.PostMessageW(hwnd, 0x0200, 0, lp(x, y))
        else:
            msg = {0: (0x0201, 0x0202), 1: (0x0207, 0x0208), 2: (0x0204, 0x0205)}.get(m.get('b', 0), (0x0201, 0x0202))
            u.PostMessageW(hwnd, msg[0] if t == 'down' else msg[1], 1, lp(x, y))
    elif t == 'wheel':
        u.PostMessageW(hwnd, 0x020A, int(-float(m.get('dy', 0))) << 16, 0)
    elif t == 'key':
        k = str(m.get('k', '')); vk = VK.get(k) or (u.VkKeyScanW(ord(k)) & 0xFF if len(k) == 1 else None)
        if vk: u.PostMessageW(hwnd, 0x0100 if m.get('down') else 0x0101, vk, 0)
    elif t == 'type':
        for ch in str(m.get('text', ''))[:200]: u.PostMessageW(hwnd, 0x0102, ord(ch), 0)


class SoloApp:
    """Runs one app on its own Windows desktop (a separate GUI session next to the real one): the computer's own
    screen, mouse and keyboard are untouched, and nothing the app shows or receives reaches them. Only for a plain
    .exe on Windows -- modern apps that lean on GPU compositing (Chrome, Electron, some games) can render blank here,
    since that drawing path is tied to the one interactive desktop; those fall back to the window-only mode below."""
    def __init__(self, label):
        import ctypes
        self.name = 'FreeLock-' + re.sub(r'\W+', '', label)[:24] + '-' + str(os.getpid())
        sa, self._sd = _permissive_sa()
        self.hdesk = ctypes.windll.user32.CreateDesktopW(self.name, None, None, 0, 0x10000000, ctypes.byref(sa))   # GENERIC_ALL
        self.size = (ctypes.windll.user32.GetSystemMetrics(0), ctypes.windll.user32.GetSystemMetrics(1))
        self.img, self.lock, self.hwnd, self.proc, self.stop = None, threading.Lock(), None, None, False
        self.ready = bool(self.hdesk)
        self.exe = self.args = ''; self.born = time.time(); self.retried = False
        if self.ready: self.thread = threading.Thread(target=self._pump, daemon=True); self.thread.start()

    def _pump(self):
        import ctypes
        ctypes.windll.user32.SetThreadDesktop(self.hdesk)
        while not self.stop:
            try:
                if not self.hwnd: self.hwnd = top_window(self.hdesk)
                im = grab_desktop_pixels(*self.size)
                with self.lock: self.img = im
                # a GPU-rendered window can come up solid black on an inactive desktop; after it has had time to
                # draw, if it is still black, relaunch the same app once with GPU rendering turned off instead
                if not self.retried and self.hwnd and 2 < time.time() - self.born < 3 and os.path.basename(self.exe).lower() in _CHROMIUM | {'firefox.exe'}:
                    small = im.resize((8, 8), Image.BILINEAR)
                    if max(small.convert('L').getdata()) < 12:
                        self.retried = True; threading.Thread(target=self._restart_no_gpu, daemon=True).start()
            except Exception: pass
            time.sleep(1 / 20)

    def _restart_no_gpu(self):
        import ctypes
        try:
            if self.proc: ctypes.windll.kernel32.TerminateProcess(self.proc, 0)
        except Exception: pass
        self.hwnd = None
        self.launch(self.exe, self.args, no_gpu=True)

    def launch(self, exe, args='', no_gpu=False):
        import ctypes
        from ctypes import wintypes
        self.exe, self.args = exe, args
        args = solo_launch_args(exe, args, no_gpu)
        class STARTUPINFO(ctypes.Structure):
            _fields_ = [('cb', wintypes.DWORD), ('lpReserved', wintypes.LPWSTR), ('lpDesktop', wintypes.LPWSTR), ('lpTitle', wintypes.LPWSTR),
                        ('dwX', wintypes.DWORD), ('dwY', wintypes.DWORD), ('dwXSize', wintypes.DWORD), ('dwYSize', wintypes.DWORD),
                        ('dwXCountChars', wintypes.DWORD), ('dwYCountChars', wintypes.DWORD), ('dwFillAttribute', wintypes.DWORD),
                        ('dwFlags', wintypes.DWORD), ('wShowWindow', wintypes.WORD), ('cbReserved2', wintypes.WORD),
                        ('lpReserved2', ctypes.c_void_p), ('hStdInput', wintypes.HANDLE), ('hStdOutput', wintypes.HANDLE), ('hStdError', wintypes.HANDLE)]
        class PROCESS_INFORMATION(ctypes.Structure):
            _fields_ = [('hProcess', wintypes.HANDLE), ('hThread', wintypes.HANDLE), ('dwProcessId', wintypes.DWORD), ('dwThreadId', wintypes.DWORD)]
        si = STARTUPINFO(); si.cb = ctypes.sizeof(si); si.lpDesktop = _winsta_name() + '\\' + self.name
        si.dwFlags = 1; si.wShowWindow = 1
        pi = PROCESS_INFORMATION()
        cmd = ctypes.create_unicode_buffer('"%s" %s' % (exe, args or ''))
        ok = ctypes.windll.kernel32.CreateProcessW(None, cmd, None, None, False, 0x08000000, None, os.path.dirname(exe) or None, ctypes.byref(si), ctypes.byref(pi))
        if ok: self.proc = pi.hProcess; self.born = time.time()
        return bool(ok)

    def frame(self):
        with self.lock: return self.img

    def input(self, m):
        if self.hwnd: solo_input(self.hwnd, m, self.size)

    def close(self):
        import ctypes
        self.stop = True
        try:
            if self.proc: ctypes.windll.kernel32.TerminateProcess(self.proc, 0)
        except Exception: pass
        try: ctypes.windll.user32.CloseDesktop(self.hdesk)
        except Exception: pass


def encode_solo_jpeg(im, size, quality):
    k = max(im.size) / size
    im2 = im.resize((int(im.width / k), int(im.height / k)), Image.BILINEAR, reducing_gap=2.0) if k > 1 else im
    buf = io.BytesIO(); im2.save(buf, 'JPEG', quality=quality)
    return zlib.adler32(buf.getvalue()), buf.getvalue()


async def stream(ws, st, mon):
    """Real-time pacing, like a video call: at most 2 frames travel at a time, so the picture is never old. The viewer says 'ack' for each frame it draws."""
    last, sent = None, 0
    with mss.mss() as sc:
        while True:
            if st['n'] <= 0:
                last = None; st['inflight'] = 0; st['times'] = []; await asyncio.sleep(0.3); continue
            if st.get('inflight', 0) >= 2:
                if time.time() - sent > 2: st['inflight'] = 0; st['times'] = []      # acknowledgements got lost: start again
                await asyncio.sleep(0.008); continue
            t0 = time.time(); size, q = LEVELS[st.get('lvl', 1)]
            if st.get('solo'):
                im = st['solo'].frame()
                if im is None: await asyncio.sleep(0.1); continue
                crc, jpg = await asyncio.to_thread(encode_solo_jpeg, im, size, q)
            else:
                area = mon
                if st.get('win'):
                    area = st['area'] = window_area(st['win'])
                    if area is None: await asyncio.sleep(0.3); continue      # app closed or minimized: show nothing else
                crc, jpg = await asyncio.to_thread(grab_jpeg, sc, area, size, q)
            if crc != last or time.time() - sent > 1:        # screen did not change: send nothing (fast + saves data)
                await ws.send(jpg); last, sent = crc, time.time()
                st['inflight'] = st.get('inflight', 0) + 1; st.setdefault('times', []).append(sent)
            await asyncio.sleep(max(0.004, 1 / 30 - (time.time() - t0)))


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


# ---------------------------------------------------------------- open one app / keep the computer reachable
def match_start_app(n, p, apps):
    """Finds the Start menu entry for a name or an .exe name, e.g. CalculatorApp.exe -> Calculator."""
    for a in apps:
        if a['Name'].lower() == n.lower(): return a['AppID']
    key = re.sub(r'(\.exe|app)+$', '', os.path.basename(p or n).lower()).replace(' ', '')
    if len(key) >= 4:
        for a in apps:
            if key in a['Name'].lower().replace(' ', '') or key in a['AppID'].lower(): return a['AppID']
    return None


def start_apps():
    r = subprocess.run(['powershell', '-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress'],
                       capture_output=True, timeout=20, creationflags=0x08000000)
    out = json.loads(r.stdout.decode('utf-8', 'replace') or '[]')
    return out if isinstance(out, list) else [out]


def launch_app(n, p):
    """Opens one app on this computer (chosen on the website). Returns (ok, message)."""
    import shutil
    try:
        if os.name == 'nt':
            if p and os.path.exists(p): os.startfile(p)
            elif p and '!' in p: subprocess.Popen(['explorer.exe', 'shell:AppsFolder\\' + p])
            else:
                found = match_start_app(n, p, start_apps())
                exe = shutil.which(p or n)
                if found: subprocess.Popen(['explorer.exe', 'shell:AppsFolder\\' + found])
                elif exe: os.startfile(exe)
                else: return False, '%s was not found on this computer.' % n   # no error box on the computer's screen
        elif sys.platform == 'darwin':
            subprocess.Popen(['open', p] if p and os.path.exists(p) else ['open', '-a', n])
        else:
            exe = p if p and os.path.exists(p) else shutil.which(p or '') or shutil.which(n.lower())
            if exe: subprocess.Popen([exe], start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else: subprocess.Popen(['gtk-launch', (p or n).lower()], start_new_session=True)
        return True, ''
    except Exception as e:
        return False, 'Could not open it: %s' % e


_awake = {'proc': None}
def keep_awake():
    """The computer does not go to sleep while FreeLock runs (the screen may still turn off), so you can reach it from anywhere."""
    try:
        if os.name == 'nt':
            import ctypes; ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)      # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        elif sys.platform == 'darwin' and not _awake['proc']:
            _awake['proc'] = subprocess.Popen(['caffeinate', '-i'])
        elif not _awake['proc']:
            import shutil
            if shutil.which('systemd-inhibit'): _awake['proc'] = subprocess.Popen(['systemd-inhibit', '--what=sleep:idle', '--who=FreeLock', '--why=Remote access', 'sleep', 'infinity'])
    except Exception as e: print('Keep-awake not available:', e)


def wake_screen():
    """Moves the mouse a little: turns the screen on if only the display was asleep."""
    try:
        if mouse is not None:
            x, y = mouse.position; mouse.position = (x + 1, y); mouse.position = (x, y)
        if os.name == 'nt':
            import ctypes; ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000002 | 0x00000001)   # ES_DISPLAY_REQUIRED once
    except Exception: pass


# ---------------------------------------------------------------- update (download with progress, then restart)
def fetch_version(server):
    try:
        with urllib.request.urlopen(server.rstrip('/') + '/api/version', timeout=10) as r: return (json.loads(r.read().decode()) or {}).get('agent')
    except Exception: return None


def download_update(server, info, progress):
    """Downloads the newest agent.py (progress 0..100), checks it, replaces this file and starts the new version."""
    me = os.path.abspath(__file__); tmp = me + '.new'
    with urllib.request.urlopen(server.rstrip('/') + '/agent/agent.py', timeout=30) as r:
        total = int(r.headers.get('Content-Length') or info.get('size') or 0); got = 0; h = hashlib.sha256(); shown = -1
        with open(tmp, 'wb') as f:
            while True:
                b = r.read(16384)
                if not b: break
                f.write(b); h.update(b); got += len(b)
                pct = min(99, int(got * 100 / total)) if total else 0
                if pct != shown: shown = pct; progress(pct)
    if info.get('sha') and h.hexdigest() != info['sha']: os.remove(tmp); raise Exception('The downloaded file is damaged. Try again.')
    compile(open(tmp, 'rb').read(), tmp, 'exec')                       # must be valid Python before it replaces the working one
    try:                                                               # new libraries, if the update needs them
        with urllib.request.urlopen(server.rstrip('/') + '/agent/requirements.txt', timeout=20) as r: req = os.path.join(os.path.dirname(me), 'requirements.txt'); open(req, 'wb').write(r.read())
        subprocess.run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', req], timeout=300)
    except Exception: pass
    os.replace(tmp, me); progress(100)


def restart_self():
    subprocess.Popen([sys.executable] + sys.argv, close_fds=True)
    os._exit(0)


# ---------------------------------------------------------------- core (network thread)
class Core:
    """Talks to the server. `ui.emit(kind, *args)` must be thread-safe; the UI calls answer/end/set_approve."""

    def __init__(self, server, name, ui):
        self.server, self.name, self.ui = server, name, ui
        self.cfg = load_cfg()
        if self.cfg and self.cfg.get('server') != server: self.cfg = None   # another server -> new identity
        self.loop = None; self.ws = None; self.scan_evt = None; self.force = False; self.st = {'n': 0}; self.ready = threading.Event(); self.pending = {}

    def start(self):
        threading.Thread(target=lambda: asyncio.run(self.main()), daemon=True).start()

    def _send(self, m):
        if self.loop and self.ws:
            asyncio.run_coroutine_threadsafe(self.ws.send(json.dumps(m)), self.loop)

    # ---- login (called by the window / console, runs in a helper thread)
    def login(self, email, pw, signup=False):
        def run():
            try:
                r = http(self.server, '/api/auth/' + ('signup' if signup else 'login'), {'email': email, 'password': pw})
                self._finish(r['token'], r['user']['email'])
            except Exception as e: self.ui.emit('login_err', str(e))
        threading.Thread(target=run, daemon=True).start()

    def google(self):
        import http.server, webbrowser
        core, got = self, threading.Event()

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(h):
                tok = (urllib.parse.parse_qs(urllib.parse.urlparse(h.path).query).get('token') or [''])[0]
                h.send_response(200 if tok else 404); h.send_header('Content-Type', 'text/html; charset=utf-8'); h.end_headers()
                if tok:
                    h.wfile.write(b'<h3>FreeLock: login done. You can close this tab.</h3>'); got.set()
                    threading.Thread(target=lambda: core._finish_safe(tok), daemon=True).start()
            def log_message(h, *a): pass
        srv = http.server.HTTPServer(('127.0.0.1', 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        threading.Thread(target=lambda: (got.wait(300), srv.shutdown()), daemon=True).start()
        webbrowser.open('%s/link/?cb=%s' % (self.server, urllib.parse.quote('http://127.0.0.1:%d/cb' % srv.server_port, safe='')))

    def _finish_safe(self, tok):
        try: self._finish(tok, '')
        except Exception as e: self.ui.emit('login_err', str(e))

    def _finish(self, token, email):
        if self.cfg:    # device existed before accounts: put it into the account
            http(self.server, '/api/devices/claim', {'id': self.cfg['devId'], 'key': self.cfg['key']}, token)
        else:
            self.cfg = register(self.server, self.name, token)
        if email: self.cfg['email'] = email
        else: self.cfg.setdefault('email', 'your account')
        save_cfg(self.cfg); self.ui.emit('creds', self.cfg); self.ready.set()

    # ---- lock code window result
    def unlock_done(self, name, ok):
        fut = self.pending.pop(name, None)
        if fut and self.loop: self.loop.call_soon_threadsafe(lambda: fut.done() or fut.set_result(bool(ok)))

    async def ask_code(self, name, asking, label=None):
        label = label or name; fut = self.loop.create_future(); self.pending[label] = fut
        self.ui.emit('unlock', label, POLICY.get('lock') or {})
        ok = await fut
        for p in procs_named(name):
            try:
                if ok: p.resume()
                else: p.kill()
            except Exception: pass
        if ok: ALLOWED.add(name)
        asking.discard(name)

    async def ask_folder(self, root, path):
        """Someone opened a locked folder in File Explorer (already sent away): ask for the code / Windows Hello, then open it for them."""
        key = 'dir:' + root; fut = self.loop.create_future(); self.pending[key] = fut
        self.ui.emit('unlock', key, POLICY.get('lock') or {}, os.path.basename(root.rstrip('\\/')) or root, 'folder')
        ok = await fut
        if ok:
            GATE.allow(root)
            await asyncio.sleep(0.4)           # let the gate open before Explorer asks for the folder
            try: os.startfile(path)
            except Exception as e: print('Could not open', path, e)

    def do_fs(self, m):
        path, out = m.get('path') or '', {'t': 'fsr', 'rid': m.get('rid'), 'path': m.get('path') or '', 'items': []}
        try:
            if path == '~pictures': path = out['path'] = os.path.join(os.path.expanduser('~'), 'Pictures')
            if path == '~desktop':
                one = os.path.join(os.environ.get('OneDrive', ''), 'Desktop')
                path = out['path'] = one if os.environ.get('OneDrive') and os.path.isdir(one) else os.path.join(os.path.expanduser('~'), 'Desktop')
            if path == '~publicdesktop': path = out['path'] = os.path.join(os.environ.get('PUBLIC', ''), 'Desktop')
            if path == '~wallpaper': path = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper')
            if path == '~home': path = out['path'] = os.path.expanduser('~')
            if m.get('op'):
                import shutil
                op, to = m['op'], m.get('to') or ''
                src = os.path.abspath(path)
                if op in ('mkdir', 'rename') and (to != os.path.basename(to) or to in ('', '.', '..')): out['err'] = 'That name is not allowed.'
                elif not path or not os.path.exists(src) or (op != 'mkdir' and os.path.dirname(src) == src): out['err'] = 'This item cannot be changed.'
                else:
                    dst = os.path.join(src, to) if op == 'mkdir' else os.path.join(os.path.dirname(src), to) if op == 'rename' else os.path.join(to, os.path.basename(src))
                    if os.path.exists(dst): out['err'] = 'Something with that name is already there.'   # never overwrite
                    elif os.path.isdir(src) and op in ('copy', 'move') and os.path.abspath(dst).startswith(src + os.sep): out['err'] = 'A folder cannot go inside itself.'
                    else:
                        if op == 'mkdir': os.mkdir(dst)
                        elif op == 'rename': os.rename(src, dst)
                        elif op == 'move': shutil.move(src, dst)
                        elif os.path.isdir(src): shutil.copytree(src, dst)
                        else: shutil.copy2(src, dst)
                        out['done'] = True
            elif m.get('put') is not None:
                if not os.path.isfile(path): out['err'] = 'This file no longer exists.'
                else:
                    import base64, shutil
                    shutil.copy2(path, path + '.bak')   # the previous version stays beside it
                    with open(path, 'wb') as f: f.write(base64.b64decode(m['put']))
                    out['saved'] = True; print('File changed by manager:', path)
            elif m.get('run'):
                if os.name != 'nt' or not os.path.isfile(path): out['err'] = 'This file cannot be opened.'
                else:
                    if m['run'] == 'with': subprocess.Popen(['rundll32.exe', 'shell32.dll,OpenAs_RunDLL', os.path.abspath(path)])
                    else: os.startfile(path)
                    out['opened'] = True
            elif m.get('del'):
                if os.name != 'nt' or not os.path.exists(path) or os.path.dirname(os.path.abspath(path)) == os.path.abspath(path): out['err'] = 'This item cannot be deleted.'
                else:
                    import ctypes
                    from ctypes import wintypes as w
                    class OP(ctypes.Structure): _fields_ = [('h', w.HWND), ('f', w.UINT), ('src', w.LPCWSTR), ('dst', w.LPCWSTR), ('fl', ctypes.c_ushort), ('ab', w.BOOL), ('map', ctypes.c_void_p), ('t', w.LPCWSTR)]
                    op = OP(None, 3, os.path.abspath(path) + '\0', None, 0x40 | 0x10 | 0x4 | 0x400, False, None, None)   # delete, to the Recycle Bin
                    out['deleted'] = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op)) == 0 and not op.ab
                    if not out['deleted']: out['err'] = 'Windows could not delete this item.'
            elif m.get('get'):
                if not os.path.isfile(path): out['err'] = 'This file no longer exists.'
                else:
                    with open(path, 'rb') as f: raw = f.read(8 * 1024 * 1024 + 1)
                    if len(raw) > 8 * 1024 * 1024: out['err'] = 'This file is larger than 8 MB.'
                    else:
                        import base64
                        out['data'] = base64.b64encode(raw).decode(); print('File sent to manager:', path)
            elif not path:
                if os.name == 'nt':
                    import ctypes
                    mask = ctypes.windll.kernel32.GetLogicalDrives()        # instant: does not wake up network / empty drives (that was making the answer too slow)
                    roots = [chr(65 + i) + ':\\' for i in range(26) if mask >> i & 1]
                else: roots = [os.path.expanduser('~'), '/']
                out['items'] = [{'n': r, 'd': True, 's': 0} for r in roots]
            else:
                names = []
                with os.scandir(path) as it:
                    for e in it:
                        try: names.append((e.name, e.is_dir(), e))
                        except OSError: names.append((e.name, False, None))
                        if len(names) >= 3000: break
                names.sort(key=lambda x: (not x[1], x[0].lower()))
                for n, d, e in names[:500]:
                    s = 0
                    if not d and e is not None:
                        try: s = e.stat().st_size
                        except OSError: pass
                    out['items'].append({'n': n, 'd': d, 's': s, 'm': int(os.path.getmtime(os.path.join(path, n))) if os.path.exists(os.path.join(path, n)) else 0})
        except PermissionError: out['err'] = 'This computer does not allow FreeLock to open this folder. Close FreeLock and open it with "Run as administrator", or choose another folder.'
        except FileNotFoundError: out['err'] = 'This folder no longer exists. Go back and choose another one.'
        except NotADirectoryError: out['err'] = 'This is a file, not a folder.'
        except Exception as e: out['err'] = ('Cannot open this folder (%s).' % str(e)[:80])
        self._send(out)

    async def send_inventory(self, ws):
        """Apps go out in small pieces so a slow upload never chokes the connection: 1) the names (small, the website shows them at once),
        2) the real icons, 20 at a time. A problem is reported to the website, which then tells the person what to do."""
        self.scan_evt = asyncio.Event(); self.force = False
        known = load_apps() or []; sent = {a['n']: a.get('i', '') for a in known}; last = [None]

        def folders():
            home = os.path.expanduser('~')
            try: return sorted(d for d in os.listdir(home) if not d.startswith('.') and os.path.isdir(os.path.join(home, d)))[:100]
            except OSError: return []

        async def push(apps, force):
            h = hashlib.md5(json.dumps([[a['n'], a['p']] for a in apps]).encode()).hexdigest()
            if force or h != last[0]:
                await ws.send(json.dumps({'t': 'inventory', 'apps': [{'n': a['n'], 'p': a['p']} for a in apps], 'folders': folders()})); last[0] = h
            batch = []
            for a in apps:
                ic = a.get('i') or ''
                if ic and (force or sent.get(a['n']) != ic): batch.append({'n': a['n'], 'i': ic}); sent[a['n']] = ic
                if len(batch) >= 20: await ws.send(json.dumps({'t': 'icons', 'items': batch})); batch = []; await asyncio.sleep(0.05)
            if batch: await ws.send(json.dumps({'t': 'icons', 'items': batch}))

        if known: await push(known, False)
        while True:
            force, self.force = self.force, False
            ok = True
            try:
                if force and known: await push(known, True)
                for icons in ((False, True) if os.name == 'nt' else (True,)):       # 1st pass: names only (seconds), 2nd pass: with the real icons
                    known = await asyncio.to_thread(scan_apps, icons, known)
                    await push(known, False)
                if WARN[0]: ok = False; await ws.send(json.dumps({'t': 'inv_err', 'msg': WARN[0]}))
            except Exception as e:
                if isinstance(e, websockets.WebSocketException): raise
                ok = False; print('App scan failed:', e)
                try: await ws.send(json.dumps({'t': 'inv_err', 'msg': friendly(e)}))
                except Exception: raise
            try: await asyncio.wait_for(self.scan_evt.wait(), 600 if ok else 90)       # a failed scan is tried again after 90 s
            except asyncio.TimeoutError: pass
            self.scan_evt.clear()

    async def watch_updates(self):
        """Checks the server for a newer FreeLock now and every 6 hours; the window then shows "Update now"."""
        while True:
            info = await asyncio.to_thread(fetch_version, self.server)
            if info and int(info.get('ver') or 0) > AGENT_VERSION: self.update_info = info; self.ui.emit('update', int(info['ver']))
            await asyncio.sleep(6 * 3600)

    def do_update(self, progress, done):
        def run():
            try: download_update(self.server, getattr(self, 'update_info', {}) or {}, progress); done(None)
            except Exception as e: done(str(e))
        threading.Thread(target=run, daemon=True).start()

    def answer(self, rid, ok): self._send({'t': 'answer', 'rid': rid, 'ok': bool(ok)})
    def end(self): self._send({'t': 'end'})

    def set_approve(self, on):
        self.cfg['approve'] = bool(on); save_cfg(self.cfg); self._send({'t': 'cfg', 'approve': bool(on)})

    async def main(self):
        self.loop = asyncio.get_running_loop()
        if not self.cfg:
            self.ui.emit('need_login', True)
            await asyncio.to_thread(self.ready.wait)          # wait until the person logged in
        else:
            self.ui.emit('creds', self.cfg)
            if not self.cfg.get('email'): self.ui.emit('need_login', False)   # older install: offer to link it to the account (can be skipped)
        asyncio.create_task(guard(self)); asyncio.create_task(self.watch_updates()); keep_awake(); GATE.start(self)
        url = self.server.replace('http', 'ws', 1) + '/ws'
        while True:
            self.st = st = {'n': 0, 'inflight': 0, 'times': [], 'lvl': 1, 'good': 0}
            try:
                with mss.mss() as s0: mon = dict(s0.monitors[1])
                self.ui.emit('state', 'connecting', 'Connecting...', 0, [])
                async with websockets.connect(url, max_size=None, ping_interval=20, ping_timeout=60) as ws:
                    self.ws = ws
                    await ws.send(json.dumps({'t': 'auth', 'role': 'agent', 'id': self.cfg['devId'], 'key': self.cfg['key'], 'approve': bool(self.cfg.get('approve')), 'v': 5}))
                    self.ui.emit('state', 'online', 'Online - ready for connections', 0, [])
                    await ws.send(json.dumps(prot_report()))
                    task = asyncio.create_task(stream(ws, st, mon)); inv = asyncio.create_task(self.send_inventory(ws))
                    try:
                        async for raw in ws:
                            if isinstance(raw, bytes): continue
                            m = json.loads(raw); t = m.get('t')
                            if t == 'policy': apply_policy(m['policy'])
                            elif t == 'ack': on_ack(st)
                            elif t == 'scan':
                                self.force = bool(m.get('icons'))
                                if self.scan_evt: self.scan_evt.set()
                            elif t == 'viewers':
                                st['n'] = m['n']; st['inflight'] = 0; st['times'] = []
                                if not m['n']:
                                    if st.get('solo'): st['solo'].close()
                                    st['solo'] = st['win'] = st['area'] = None
                                self.ui.emit('state', 'busy' if m['n'] else 'online', ('Connected: %s' % ', '.join(m.get('ips') or ['someone'])) if m['n'] else 'Online - ready for connections', m['n'], m.get('ips') or [])
                            elif t == 'launch' and st['n'] > 0:
                                n_, p_ = str(m.get('n', '')), str(m.get('p', ''))
                                if st.get('solo'): st['solo'].close()
                                st['solo'] = st['win'] = st['area'] = None
                                if m.get('solo') and os.name == 'nt' and p_ and os.path.exists(p_):
                                    solo = SoloApp(n_ or 'app')
                                    ok, msg = (True, '') if solo.ready and solo.launch(p_) else (False, 'Could not open its own desktop; opening normally instead.')
                                    if ok: st['solo'] = solo
                                    else:
                                        solo.close(); ok, msg = await asyncio.to_thread(launch_app, n_, p_)
                                else:
                                    before = {w[0] for w in list_windows()}
                                    ok, msg = await asyncio.to_thread(launch_app, n_, p_)
                                    if ok and m.get('solo'):
                                        h = await asyncio.to_thread(find_window, n_, p_, before)
                                        if h: bring_front(h); st['area'] = window_area(h); st['win'] = h
                                        else: ok, msg = False, 'The app window was not found, so the whole screen is shown.'
                                await ws.send(json.dumps({'t': 'launched', 'n': m.get('n', ''), 'ok': ok, 'msg': msg}))
                            elif t == 'uninstall_self' and st['n'] > 0:
                                await ws.send(json.dumps({'t': 'launched', 'n': 'FreeLock', 'ok': False, 'msg': 'FreeLock is being removed from this computer.'}))
                                await asyncio.to_thread(remove_self); os._exit(0)
                            elif t == 'uninstall' and st['n'] > 0:
                                if os.name == 'nt':
                                    os.startfile('ms-settings:appsfeatures'); msg = 'Settings opened: find the app and press Uninstall.'
                                else: msg = 'Uninstall is not supported on this computer yet.'
                                await ws.send(json.dumps({'t': 'launched', 'n': m.get('n', ''), 'ok': False, 'msg': msg}))
                            elif t == 'wake' and st['n'] > 0: wake_screen()
                            elif t == 'unfocus' and st['n'] > 0:
                                if st.get('solo'): st['solo'].close()
                                st['solo'] = st['win'] = st['area'] = None
                            elif t == 'allow': TEMP[(m['kind'], str(m['n']).lower())] = time.time() + int(m['secs'])
                            elif t == 'fs': threading.Thread(target=self.do_fs, args=(m,), daemon=True).start()
                            elif t == 'request': self.ui.emit('request', m['rid'], m.get('ip', '?'), bool(m.get('keyed')))
                            elif t == 'cancel': self.ui.emit('cancel', m['rid'])
                            elif t == 'error': self.ui.emit('state', 'error', m['msg'], 0, []); print(m['msg']); return
                            elif st['n'] > 0:
                                if st.get('solo'): st['solo'].input(m)
                                elif not st.get('win'): handle(m, mon)
                                elif st.get('area'): handle(m, st['area'])
                    finally:
                        task.cancel(); inv.cancel(); st['n'] = 0; self.ws = None
            except (OSError, websockets.WebSocketException) as e:
                print('Connection lost (%s). Retrying in 3s...' % e)
                self.ui.emit('state', 'connecting', 'Connection lost - retrying...', 0, [])
            await asyncio.sleep(2)


# ---------------------------------------------------------------- console UI (fallback / --nogui)
class Console:
    can_prompt = False

    def __init__(self): self.core = None

    def emit(self, kind, *a):
        if kind == 'state': print('[%s] %s' % (a[0], a[1]))
        elif kind == 'need_login' and a[0]:
            def ask():
                import getpass
                print('\nLog in with your FreeLock account (type G for Google).')
                while not self.core.ready.is_set():
                    em = input('Email: ').strip()
                    if em.lower() == 'g': self.core.google(); self.core.ready.wait(); return
                    self.core.login(em, getpass.getpass('Password: '))
                    self.core.ready.wait(6)
            threading.Thread(target=ask, daemon=True).start()
        elif kind == 'login_err': print('Login failed:', a[0])
        elif kind == 'creds': print('Linked. Device ID: %s' % a[0]['devId'])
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
    can_prompt = True
    BRAND, BG, INK, MUTED = '#4f46e5', '#f8fafc', '#0f172a', '#64748b'

    
    def __init__(self, minimized):
        import tkinter as tk
        from tkinter import ttk
        import math

        self.tk, self.ttk, self.q, self.popups, self.core, self.key, self.shown = (
            tk, ttk, queue.Queue(), {}, None, '', False
        )

        self.unlocks, self.hello_ui = {}, {}

        # Modern color theme
        self.BG = "#FFFFFF"
        CARD_BG = "#FFFFFF"
        WINDOW_BG = "#EAF0FA"
        BRAND = "#4F46E5"
        TEXT = "#1E293B"
        MUTED = "#64748B"

        self.BRAND = BRAND
        self.INK = TEXT
        self.MUTED = MUTED

        # Main window
        r = self.root = tk.Tk()
        r.title("FreeLock")
        r.geometry("460x560")
        r.resizable(False, False)
        r.configure(bg=WINDOW_BG)

        # Closing the window keeps FreeLock running
        r.protocol("WM_DELETE_WINDOW", r.iconify)

        # Background canvas
        canvas = tk.Canvas(
            r,
            width=460,
            height=560,
            bg=WINDOW_BG,
            highlightthickness=0
        )
        canvas.pack(fill="both", expand=True); self.canvas = canvas

        # Soft gradient background
        start = (239, 244, 255)
        end = (222, 231, 250)

        for y in range(560):
            t = y / 560
            color = tuple(
                int(start[i] * (1 - t) + end[i] * t)
                for i in range(3)
            )
            canvas.create_line(
                0, y, 460, y,
                fill="#%02x%02x%02x" % color
            )

        # Rounded rectangle helper
        def rounded_rect(x1, y1, x2, y2, radius=24):
            points = []

            corners = [
                (x1 + radius, y1 + radius, 180, 270),
                (x2 - radius, y1 + radius, 270, 360),
                (x2 - radius, y2 - radius, 0, 90),
                (x1 + radius, y2 - radius, 90, 180)
            ]

            for cx, cy, start_angle, end_angle in corners:
                for angle in range(start_angle, end_angle + 1, 10):
                    rad = math.radians(angle)
                    points.append((
                        cx + radius * math.cos(rad),
                        cy + radius * math.sin(rad)
                    ))

            return points

        # Card shadow
        shadow = rounded_rect(13, 15, 449, 555, 26)

        canvas.create_polygon(
            shadow,
            smooth=True,
            fill="#CBD5E1",
            outline=""
        )

        # Main white card
        card = rounded_rect(10, 10, 446, 550, 26)

        canvas.create_polygon(
            card,
            smooth=True,
            fill=CARD_BG,
            outline="#E2E8F0",
            width=1
        )

        # Main content frame
        f = self.main_f = tk.Frame(
            canvas,
            bg=CARD_BG,
            padx=22,
            pady=18,
            bd=0,
            highlightthickness=0
        )

        canvas.create_window(
            230,
            280,
            window=f,
            width=400,
            height=520
        )

        # Application title
        tk.Label(
            f,
            text="FreeLock",
            font=("Segoe UI", 22, "bold"),
            fg=BRAND,
            bg=CARD_BG
        ).pack(anchor="w")

        # Description
        tk.Label(
            f,
            text=(
                "This computer is linked to your FreeLock account. "
                "Manage it from the FreeLock website."
            ),
            font=("Segoe UI", 9),
            fg=MUTED,
            bg=CARD_BG,
            wraplength=350,
            justify="left"
        ).pack(anchor="w", pady=(3, 18))

        # Device information
        self.id_v = tk.StringVar(value="Registering...")
        self.key_v = tk.StringVar(value="")
        self.st_v = tk.StringVar(value="Starting...")

        self._field(
            f,
            "Device ID",
            self.id_v,
            lambda: self._copy(self.id_v.get())
        )

        self.kf = self._field(
            f,
            "Secret key",
            self.key_v,
            lambda: self._copy(self.key),
            reveal=True
        )

        # Connection status
        row = tk.Frame(f, bg=CARD_BG)
        row.pack(fill="x", pady=(18, 12))

        self.dot = tk.Label(
            row,
            text="●",
            fg="#16A34A",
            bg=CARD_BG,
            font=("Segoe UI", 13, "bold")
        )
        self.dot.pack(side="left")

        tk.Label(
            row,
            textvariable=self.st_v,
            bg=CARD_BG,
            fg=TEXT,
            font=("Segoe UI", 9),
            wraplength=310,
            justify="left"
        ).pack(side="left", padx=7)

        # Keep existing reference for compatibility.
        # Disconnect button is no longer displayed.
        self.end_b = tk.Button(
            row,
            text="Disconnect",
            command=lambda: self.core.end(),
            state="disabled"
        )

        # Preserve approval variable without displaying checkbox.
        self.ask_v = tk.BooleanVar(value=False)

        # Update section (preserved)
        self.upd_f = tk.Frame(f, bg=CARD_BG)

        self.upd_v = tk.StringVar(
            value="Version %d" % AGENT_VERSION
        )

        tk.Label(
            self.upd_f,
            textvariable=self.upd_v,
            bg=CARD_BG,
            fg=TEXT,
            font=("Segoe UI", 9)
        ).pack(anchor="w")

        self.upd_bar = ttk.Progressbar(
            self.upd_f,
            maximum=100,
            length=350
        )

        self.upd_b = tk.Button(
            self.upd_f,
            text="Update now",
            relief="flat",
            bg=BRAND,
            fg="white",
            activebackground="#4338CA",
            activeforeground="white",
            font=("Segoe UI", 10, "bold"),
            cursor="hand2",
            command=self.start_update
        )

        self.upd_b.pack(
            fill="x",
            ipady=5,
            pady=(6, 0)
        )

        # Information text
        tk.Label(
            f,
            text=(
                "Locked apps ask for your lock code. "
                "your device is protected know!"
                "click send to complete procces"
            ),
            fg=MUTED,
            bg=CARD_BG,
            font=("Segoe UI", 8),
            justify="left",
            wraplength=350
        ).pack(anchor="w", pady=(14, 0))

        # Bottom navigation
        bar = tk.Frame(f, bg=CARD_BG)
        bar.pack(side="bottom", fill="x", pady=(10, 0))

        self.hide_b = tk.Button(
            bar,
            text="Hide",
            command=r.iconify,
            relief="flat",
            bg="#EEF2FF",
            fg=BRAND,
            activebackground="#E0E7FF",
            activeforeground=BRAND,
            font=("Segoe UI", 9, "bold"),
            cursor="hand2",
            padx=18,
            pady=6
        )

        self.hide_b.pack(side="left")

        self.share_b = tk.Button(
            bar,
            text="Share admin",
            command=self.share_admin,
            relief="flat",
            bg="#EEF2FF",
            fg=BRAND,
            activebackground="#E0E7FF",
            activeforeground=BRAND,
            font=("Segoe UI", 9, "bold"),
            cursor="hand2",
            padx=12,
            pady=6
        )
        self.share_b.pack(side="right")

        # Quit FreeLock button removed.

        # Subtle online indicator animation
        self._status_animation = False

        def animate_status():
            if not r.winfo_exists():
                return

            self._status_animation = not self._status_animation

            color = (
                "#16A34A"
                if self._status_animation
                else "#86EFAC"
            )

            try:
                self.dot.configure(fg=color)
                r.after(700, animate_status)
            except tk.TclError:
                pass

        animate_status()

        # Existing functionality
        self.build_login()

        if minimized:
            r.iconify()

        r.after(150, self.poll)

    def build_login(self):
        tk = self.tk; lf = self.login_f = tk.Frame(self.root, bg=self.BG, padx=22, pady=18)
        tk.Label(lf, text='FreeLock', font=('Segoe UI', 20, 'bold'), fg=self.BRAND, bg=self.BG).pack(anchor='w')
        tk.Label(lf, text='Log in with your FreeLock account. This computer will then appear in your account by itself.', fg=self.MUTED, bg=self.BG, wraplength=390, justify='left').pack(anchor='w', pady=(0, 10))
        self.em, self.pw, self.lerr = tk.StringVar(), tk.StringVar(), tk.StringVar()
        for label, var, show in (('Email', self.em, ''), ('Password', self.pw, '*')):
            tk.Label(lf, text=label, font=('Segoe UI', 9, 'bold'), fg=self.MUTED, bg=self.BG).pack(anchor='w', pady=(6, 2))
            e = tk.Entry(lf, textvariable=var, show=show, font=('Segoe UI', 12), relief='solid', bd=1); e.pack(fill='x', ipady=4)
            e.bind('<Return>', lambda ev: self.do_login(False))
        tk.Label(lf, textvariable=self.lerr, fg='#dc2626', bg=self.BG, wraplength=390, justify='left').pack(anchor='w', pady=6)
        self.login_b = tk.Button(lf, text='Log in', relief='flat', bg=self.BRAND, fg='white', command=lambda: self.do_login(False)); self.login_b.pack(fill='x', ipady=5, pady=2)
        tk.Button(lf, text='Create account', relief='flat', bg='#e2e8f0', command=lambda: self.do_login(True)).pack(fill='x', ipady=5, pady=2)
        tk.Button(lf, text='Continue with Google (opens your browser)', relief='flat', bg='#e2e8f0', command=self.do_google).pack(fill='x', ipady=5, pady=2)
        self.skip_b = tk.Button(lf, text='Skip for now', relief='flat', bg=self.BG, fg=self.MUTED, command=self.hide_login)

    def do_login(self, signup):
        self.lerr.set('Please wait...'); self.core.login(self.em.get().strip(), self.pw.get(), signup)

    def do_google(self):
        self.lerr.set('Finish the login in your browser, then come back here.'); self.core.google()

    def show_login(self, required):
        self.canvas.pack_forget(); self.login_f.pack(fill='both', expand=True)   # the main card lives inside the canvas
        if required: self.skip_b.pack_forget()
        else: self.skip_b.pack(pady=4)
        self.root.deiconify()

    def hide_login(self):
        self.login_f.pack_forget(); self.canvas.pack(fill='both', expand=True)

    def share_admin(self):
        from tkinter import messagebox
        import webbrowser

        if not self.core:
            messagebox.showerror("FreeLock", "The FreeLock connection is not ready yet.")
            return

        query = urllib.parse.urlencode({
            "shareAdmin": "1",
            "email": "niyonsabaemery3@gmail.com",
            "lock": "1",
            "remote": "1",
        })
        url = self.core.server.rstrip("/") + "/settings?" + query
        if not webbrowser.open(url):
            messagebox.showerror("FreeLock", "Could not open your browser. Open this page:\n" + url)

    def unlock_popup(self, name, lk, shown=None, what='app'):
        """name = key the Core waits for; shown = what the person sees; what = 'app' | 'folder'."""
        tk = self.tk; w = tk.Toplevel(self.root); w.title('FreeLock - locked'); w.configure(bg='white'); w.attributes('-topmost', True); w.resizable(False, False)
        tk.Label(w, text='This %s is locked' % what, font=('Segoe UI', 14, 'bold'), bg='white', fg=self.INK).pack(padx=28, pady=(18, 2))
        tk.Label(w, text='%s\n%s to open it.' % (shown or name, {'pin': 'Enter the PIN', 'pattern': 'Draw the pattern'}.get(lk.get('mode'), 'Enter the password')), bg='white', fg=self.MUTED, justify='center', wraplength=330).pack(padx=28)
        v, err = tk.StringVar(), tk.StringVar(); done = []

        def finish(ok):
            if done: return
            done.append(1); self.unlocks.pop(name, None); self.core.unlock_done(name, ok)
            try: w.destroy()
            except Exception: pass
        self.unlocks[name] = finish
        if lk.get('mode') == 'pattern':
            e = self.pattern_pad(w, lambda code: finish(True) if try_code(code, err) else None)
        else:
            e = tk.Entry(w, textvariable=v, show='*', font=('Segoe UI', 16), justify='center', relief='solid', bd=1); e.pack(padx=28, pady=10, ipady=4)
        tk.Label(w, textvariable=err, fg='#dc2626', bg='white').pack()

        def ok(_=None):
            if try_code(v.get(), err): finish(True)
            else: v.set('')
        b = tk.Frame(w, bg='white'); b.pack(pady=(4, 8))
        tk.Button(b, text='Open', width=10, bg=self.BRAND, fg='white', relief='flat', command=ok).pack(side='left', padx=6)
        tk.Button(b, text='Close the app' if what == 'app' else 'Cancel', width=12, bg='#e2e8f0', relief='flat', command=lambda: finish(False)).pack(side='left', padx=6)
        hb = tk.Button(w, text='Use fingerprint / Windows Hello', bg='#e2e8f0', relief='flat')
        if lk.get('fp') and os.name == 'nt':       # fingerprint chosen in Settings: offered when this PC has Windows Hello set up
            def ask_hello():
                hb.config(state='disabled', text='Waiting for Windows Hello...')
                def run():
                    good = hello('ask', 'Unlock %s' % (shown or name))
                    self.q.put(('hello_done', (name, good)))
                threading.Thread(target=run, daemon=True).start()
            hb.config(command=ask_hello)
            self.hello_ui[name] = (hb, lambda: hb.pack(pady=(0, 6), padx=28, fill='x', ipady=3))
            threading.Thread(target=lambda: self.q.put(('hello_show', (name,))) if hello('check') else None, daemon=True).start()
        tk.Frame(w, bg='white', height=10).pack()
        e.bind('<Return>', ok); w.protocol('WM_DELETE_WINDOW', lambda: finish(False))
        w.lift(); w.focus_force(); e.focus_force(); w.bell()

    def pattern_pad(self, parent, on_done, size=210):
        """3 x 3 dots: press, drag through at least 4 dots, release. on_done gets "0-1-2-5" (same as the website and the phone)."""
        tk = self.tk; c = tk.Canvas(parent, width=size, height=size, bg='#f1f5f9', highlightthickness=0); c.pack(padx=28, pady=10)
        cell, path, cur = size / 3, [], {}
        pos = lambda i: ((i % 3 + .5) * cell, (i // 3 + .5) * cell)
        def draw(x=None, y=None):
            c.delete('all')
            for k in range(1, len(path)): c.create_line(*pos(path[k - 1]), *pos(path[k]), fill=self.BRAND, width=5, capstyle='round')
            if path and x is not None: c.create_line(*pos(path[-1]), x, y, fill=self.BRAND, width=5, capstyle='round')
            for i in range(9):
                px, py = pos(i); r = 11 if i in path else 7; c.create_oval(px - r, py - r, px + r, py + r, fill=self.BRAND if i in path else '#94a3b8', outline='')
        def hit(x, y):
            for i in range(9):
                px, py = pos(i)
                if (x - px) ** 2 + (y - py) ** 2 < (cell * .3) ** 2: return i
        def down(e): path.clear(); move(e)
        def move(e):
            i = hit(e.x, e.y)
            if i is not None and i not in path: path.append(i)
            draw(e.x, e.y)
        def up(e):
            code = '-'.join(map(str, path)); n = len(path); path.clear(); draw()
            if n: on_done(code if n >= 4 else '')
        c.bind('<Button-1>', down); c.bind('<B1-Motion>', move); c.bind('<ButtonRelease-1>', up); draw()
        return c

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
        if kind == 'need_login': self.show_login(a[0])
        elif kind == 'login_err': self.lerr.set(a[0])
        elif kind == 'unlock': self.unlock_popup(*a)
        elif kind == 'hello_show':
            h = self.hello_ui.get(a[0])
            if h and a[0] in self.unlocks: h[1]()
        elif kind == 'hello_done':
            h = self.hello_ui.pop(a[0], None); fin = self.unlocks.get(a[0])
            if a[1] and fin: fin(True)
            elif h:
                try: h[0].config(state='normal', text='Use fingerprint / Windows Hello')
                except Exception: pass
        elif kind == 'creds':
            if self.login_f.winfo_ismapped() and a[0].get('email'): self.hide_login()
            self.id_v.set(a[0]['devId']); self.key = a[0]['key']; self.shown = True; self._toggle(); self.ask_v.set(bool(a[0].get('approve')))
        elif kind == 'state':
            s, text, n, _ = a
            self.st_v.set(text); self.dot.config(fg={'online': '#16a34a', 'busy': '#2563eb', 'connecting': '#f59e0b', 'error': '#dc2626'}.get(s, '#94a3b8'))
            self.end_b.config(state='normal' if n else 'disabled')
        elif kind == 'update': self.upd_v.set('New version %d is ready (you have %d)' % (a[0], AGENT_VERSION)); self.upd_f.pack(fill='x', pady=(10, 0))
        elif kind == 'request': self.popup(*a)
        elif kind == 'cancel':
            w = self.popups.pop(a[0], None)
            if w: w.destroy()

    def start_update(self):
        self.upd_b.config(state='disabled'); self.upd_bar.pack(fill='x', pady=(6, 0))
        def prog(p): self.root.after(0, lambda: (self.upd_bar.config(value=p), self.upd_v.set('Downloading update... %d%%' % p)))
        def done(err):
            def ui():
                if err: self.upd_v.set('Update failed: ' + err); self.upd_b.config(state='normal'); self.upd_bar.pack_forget()
                else: self.upd_v.set('100% - restarting FreeLock...'); self.upd_bar.config(value=100); self.root.after(800, restart_self)
            self.root.after(0, ui)
        self.core.do_update(prog, done)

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
