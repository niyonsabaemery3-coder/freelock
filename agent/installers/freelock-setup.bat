@echo off
setlocal enableextensions
title FreeLock Setup
set "SERVER=__SERVER__"
set "DIR=%LOCALAPPDATA%\FreeLock"
echo.
echo  FreeLock Setup  -  please wait 1-3 minutes, do not close this window.
echo.
if not exist "%DIR%" mkdir "%DIR%"

rem ---- 1. find Python 3.9+ (install it silently if missing) ----
set "PY="
for %%P in ("%LOCALAPPDATA%\Programs\Python\Python312\python.exe" "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" "%LOCALAPPDATA%\Programs\Python\Python310\python.exe") do if exist %%P if not defined PY set "PY=%%~P"
if not defined PY for /f "delims=" %%i in ('where python 2^>nul') do if not defined PY (echo %%i | findstr /i "WindowsApps" >nul || set "PY=%%i")
if defined PY "%PY%" -c "import sys,tkinter;sys.exit(0 if sys.version_info>=(3,9) else 1)" >nul 2>&1 || set "PY="
if not defined PY (
  echo [1/4] Installing Python ...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest 'https://www.python.org/ftp/python/3.12.8/python-3.12.8-amd64.exe' -OutFile '%DIR%\python-setup.exe'" || goto :fail
  "%DIR%\python-setup.exe" /quiet InstallAllUsers=0 PrependPath=1 Include_tcltk=1 Include_launcher=0 Include_test=0 || goto :fail
  del "%DIR%\python-setup.exe" >nul 2>&1
  set "PY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
) else echo [1/4] Python found: %PY%
if not exist "%PY%" goto :fail

rem ---- 2. download the agent ----
echo [2/4] Downloading FreeLock ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest '%SERVER%/agent/agent.py' -OutFile '%DIR%\agent.py'; Invoke-WebRequest '%SERVER%/agent/requirements.txt' -OutFile '%DIR%\requirements.txt'" || goto :fail

rem ---- 3. private environment + libraries ----
echo [3/4] Installing libraries ...
if not exist "%DIR%\venv\Scripts\pythonw.exe" "%PY%" -m venv "%DIR%\venv" || goto :fail
"%DIR%\venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r "%DIR%\requirements.txt" || goto :fail

rem ---- 4. shortcuts: Desktop + start with Windows ----
echo [4/4] Creating shortcuts ...
(
echo a = ""
echo For Each x In WScript.Arguments: a = a ^& " " ^& x: Next
echo CreateObject("WScript.Shell"^).Run """%DIR%\venv\Scripts\pythonw.exe"" ""%DIR%\agent.py"" --server %SERVER%" ^& a, 0, False
) > "%DIR%\FreeLock.vbs"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=New-Object -ComObject WScript.Shell; foreach($p in @([Environment]::GetFolderPath('Desktop')+'\FreeLock.lnk',[Environment]::GetFolderPath('Startup')+'\FreeLock.lnk')){$l=$s.CreateShortcut($p);$l.TargetPath='wscript.exe';$l.Arguments='\"%DIR%\FreeLock.vbs\"';$l.WorkingDirectory='%DIR%';$l.Save()}; $a=$s.CreateShortcut([Environment]::GetFolderPath('Startup')+'\FreeLock.lnk');$a.TargetPath='wscript.exe';$a.Arguments='\"%DIR%\FreeLock.vbs\" --minimized';$a.Save()"
schtasks /create /f /tn "FreeLock" /tr "wscript.exe \"%DIR%\FreeLock.vbs\" --minimized" /sc onlogon /rl limited >nul 2>&1
echo.
echo  Done! Opening FreeLock ...
start "" wscript.exe "%DIR%\FreeLock.vbs"
timeout /t 4 >nul
exit /b 0

:fail
echo.
echo  Setup failed. Check your internet connection and run this file again.
pause
exit /b 1
