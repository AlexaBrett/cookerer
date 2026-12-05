#!/bin/sh
set -eu

PUID="${PUID:-99}"
PGID="${PGID:-100}"
DB_PATH="${DATABASE_PATH:-/data/cookerer.db}"
DATA_DIR="$(dirname "$DB_PATH")"

if [ "$DB_PATH" != ":memory:" ] && [ "$DATA_DIR" != "." ] && [ "$DATA_DIR" != "/" ]; then
    mkdir -p "$DATA_DIR"
fi

if [ "$(id -u)" = "0" ]; then
    if [ "$DB_PATH" != ":memory:" ] && [ "$DATA_DIR" != "." ] && [ "$DATA_DIR" != "/" ]; then
        chown -R "${PUID}:${PGID}" "$DATA_DIR"
    fi
    exec gosu "${PUID}:${PGID}" "$@"
fi

exec "$@"
