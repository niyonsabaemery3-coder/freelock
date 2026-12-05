#!/usr/bin/env bash
# FreeLock setup for Linux and macOS. Installs Python if needed, then starts the FreeLock app.
set -e
SERVER="__SERVER__"
DIR="$HOME/.freelock-app"
mkdir -p "$DIR"
echo; echo " FreeLock Setup - please wait 1-3 minutes."; echo
SUDO=""; [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null && SUDO="sudo"

have_py() { command -v python3 >/dev/null && python3 -c 'import sys,tkinter,venv;sys.exit(0 if sys.version_info>=(3,9) else 1)' 2>/dev/null; }
if ! have_py; then
  echo "[1/4] Installing Python ..."
  if [ "$(uname)" = "Darwin" ]; then
    command -v brew >/dev/null || { echo "Install Homebrew first (https://brew.sh) then run this again."; exit 1; }
    brew install python@3.12 python-tk@3.12
  elif command -v apt-get >/dev/null; then $SUDO apt-get update -y && $SUDO apt-get install -y python3 python3-venv python3-pip python3-tk scrot xclip
  elif command -v dnf >/dev/null; then $SUDO dnf install -y python3 python3-tkinter python3-pip
  elif command -v pacman >/dev/null; then $SUDO pacman -Sy --noconfirm python tk python-pip
  else echo "Please install Python 3.9+ with tkinter, then run this again."; exit 1; fi
else echo "[1/4] Python found."; fi

echo "[2/4] Downloading FreeLock ..."
curl -fsSL "$SERVER/agent/agent.py" -o "$DIR/agent.py"
curl -fsSL "$SERVER/agent/requirements.txt" -o "$DIR/requirements.txt"

echo "[3/4] Installing libraries ..."
[ -x "$DIR/venv/bin/python" ] || python3 -m venv "$DIR/venv"
"$DIR/venv/bin/python" -m pip install --disable-pip-version-check -q -r "$DIR/requirements.txt"

echo "[4/4] Creating launcher ..."
printf '#!/usr/bin/env bash\nexec "%s/venv/bin/python" "%s/agent.py" --server "%s" "$@"\n' "$DIR" "$DIR" "$SERVER" > "$DIR/freelock"
chmod +x "$DIR/freelock"
if [ "$(uname)" != "Darwin" ]; then
  mkdir -p "$HOME/.config/autostart"
  printf '[Desktop Entry]\nType=Application\nName=FreeLock\nExec=%s/freelock --minimized\n' "$DIR" > "$HOME/.config/autostart/freelock.desktop"
  mkdir -p "$HOME/.local/share/applications"
  printf '[Desktop Entry]\nType=Application\nName=FreeLock\nExec=%s/freelock\nTerminal=false\n' "$DIR" > "$HOME/.local/share/applications/freelock.desktop"
fi
echo; echo " Done! Opening FreeLock ..."
nohup "$DIR/freelock" >/dev/null 2>&1 &
