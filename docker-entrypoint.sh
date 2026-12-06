#!/bin/sh
set -eu

if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/data /app/data/pbf /app/data/index /app/data/tmp
  chown -R node:node /app/data 2>/dev/null || true
  chmod -R u+rwX,g+rwX /app/data 2>/dev/null || true
  export HOME=/home/node
  if setpriv --reuid=node --regid=node --init-groups sh -c "test -w /app/data/pbf && test -w /app/data/tmp" 2>/dev/null; then
    exec setpriv --reuid=node --regid=node --init-groups "$@"
  fi
  echo "Peringatan: bind-mount /app/data menolak perubahan UID ke node; menjalankan kontainer tanpa turun UID agar tetap dapat menulis." >&2
fi

exec "$@"
