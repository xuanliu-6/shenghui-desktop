@echo off
rem Shenghui desktop launcher. Clears ELECTRON_RUN_AS_NODE (otherwise Electron runs as Node)
rem and passes the app folder explicitly so the exe always finds package.json.
setlocal
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if not defined SHENGHUI_GPU set SHENGHUI_GPU=high
start "" "%~dp0shenghui.exe" "%~dp0."
endlocal
