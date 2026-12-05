#!/bin/sh
set -eu

PUID="${PUID:-99}"
PGID="${PGID:-100}"
DATA_DIR="$(dirname "${DATABASE_PATH:-/data/cookerer.db}")"

mkdir -p "$DATA_DIR"

if [ "$(id -u)" = "0" ]; then
    chown -R "${PUID}:${PGID}" "$DATA_DIR"
    exec gosu "${PUID}:${PGID}" "$@"
fi

exec "$@"
