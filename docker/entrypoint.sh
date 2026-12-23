#!/bin/sh
set -eu

PUID="${PUID:-99}"
PGID="${PGID:-100}"
DB_PATH="${DATABASE_PATH:-/data/cookerer.db}"
DATA_DIR="$(dirname "$DB_PATH")"

case "$PUID" in ''|*[!0-9]*) echo "entrypoint: invalid numeric PUID '$PUID'" >&2; exit 1 ;; esac
case "$PGID" in ''|*[!0-9]*) echo "entrypoint: invalid numeric PGID '$PGID'" >&2; exit 1 ;; esac

HAS_DATA_DIR=0
if [ "$DB_PATH" != ":memory:" ] && [ "$DATA_DIR" != "." ] && [ "$DATA_DIR" != "/" ]; then
    HAS_DATA_DIR=1
    mkdir -p "$DATA_DIR"
fi

if [ "$(id -u)" = "0" ]; then
    if [ "$PUID" -ne 0 ]; then
        export HOME="/tmp/home-${PUID}"
        export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/tmp/.cache-${PUID}}"
        if ! mkdir -p "$HOME"; then
            echo "entrypoint: warning: could not create HOME '$HOME'" >&2
        elif ! chown "${PUID}:${PGID}" "$HOME"; then
            echo "entrypoint: warning: could not chown HOME '$HOME' to ${PUID}:${PGID}" >&2
        fi
        if ! mkdir -p "$XDG_CACHE_HOME"; then
            echo "entrypoint: warning: could not create XDG_CACHE_HOME '$XDG_CACHE_HOME'" >&2
        elif ! chown "${PUID}:${PGID}" "$XDG_CACHE_HOME"; then
            echo "entrypoint: warning: could not chown XDG_CACHE_HOME '$XDG_CACHE_HOME' to ${PUID}:${PGID}" >&2
        fi
    else
        if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ]; then
            export HOME="/tmp/home-0"
            if ! mkdir -p "$HOME"; then
                echo "entrypoint: warning: could not create HOME '$HOME'" >&2
            fi
        fi
        export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/tmp/.cache-0}"
        if ! mkdir -p "$XDG_CACHE_HOME"; then
            echo "entrypoint: warning: could not create XDG_CACHE_HOME '$XDG_CACHE_HOME'" >&2
        fi
    fi
    if [ "$HAS_DATA_DIR" = "1" ]; then
        find "$DATA_DIR" \( ! -uid "$PUID" -o ! -gid "$PGID" \) -exec chown -h "${PUID}:${PGID}" {} + 2>&1 | awk -v dir="$DATA_DIR" -v ug="${PUID}:${PGID}" '
            NR <= 20 { print "entrypoint: warning: chown " dir " (" ug "): " $0 }
            END { if (NR > 20) print "entrypoint: warning: omitted " (NR - 20) " additional chown warning(s)" }
        ' >&2
    fi
    exec gosu "${PUID}:${PGID}" env HOME="${HOME:-/tmp/home-${PUID}}" "$@"
fi

CURRENT_UID="$(id -u)"
if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ] || ! mkdir -p "$HOME" 2>/dev/null || [ ! -w "$HOME" ]; then
    export HOME="/tmp/home-${CURRENT_UID}"
    if ! mkdir -p "$HOME"; then
        echo "entrypoint: warning: could not create HOME '$HOME'" >&2
    fi
fi
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/tmp/.cache-${CURRENT_UID}}"
if ! mkdir -p "$XDG_CACHE_HOME"; then
    echo "entrypoint: warning: could not create XDG_CACHE_HOME '$XDG_CACHE_HOME'" >&2
fi

exec "$@"
