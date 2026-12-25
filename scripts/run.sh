#!/bin/sh
set -eu
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
runtime=${DAZI_NODE_HOME:-"$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node"}
if [ -x "$runtime/bin/node" ]; then
  exec "$runtime/bin/node" "$base/dazi.mjs" "$@"
fi
exec node "$base/dazi.mjs" "$@"
