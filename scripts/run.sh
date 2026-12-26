#!/bin/sh
set -eu
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
if [ -x "$base/../runtime/node" ]; then
  exec "$base/../runtime/node" "$base/dazi.mjs" "$@"
fi
exec node "$base/dazi.mjs" "$@"
