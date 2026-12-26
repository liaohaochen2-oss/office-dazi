#!/bin/sh
cd "$(dirname "$0")" || exit 1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if ! sh scripts/run.sh desk "$HOME/Library/Application Support/OfficeDazi/Workspace" --open; then
  printf '\n启动失败，请检查是否已安装 Node.js 20 或更高版本，或下载完整桌面版。\n按回车退出。'
  read -r answer
fi
