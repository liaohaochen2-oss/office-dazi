@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title 办公搭子 4.0
set "DAZI_NODE=node"
if exist "runtime\node.exe" (
  set "DAZI_NODE=%~dp0runtime\node.exe"
  set "DAZI_PYTHON=%~dp0runtime\python\python.exe"
)
"%DAZI_NODE%" scripts\dazi.mjs desk "%LOCALAPPDATA%\OfficeDazi\Workspace" --open
if errorlevel 1 (
  echo 无法启动，请检查安装包是否完整。如果使用源码，请先安装 Node.js 20 或更高版本。
  pause
)
