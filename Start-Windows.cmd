@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not defined DAZI_NODE_HOME set "DAZI_NODE_HOME=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node"
set "DAZI_NODE=node"
if exist "%DAZI_NODE_HOME%\node.exe" set "DAZI_NODE=%DAZI_NODE_HOME%\node.exe"
"%DAZI_NODE%" scripts\dazi.mjs desk --open
if errorlevel 1 (
  echo Check Node.js 20+ or the Codex runtime, then try again.
  pause
)
