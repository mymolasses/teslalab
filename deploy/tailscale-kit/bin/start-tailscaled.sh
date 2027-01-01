#!/bin/sh
DIR="/home/tesla/tailscale-kit"
[ -f "$DIR/config.env" ] && . "$DIR/config.env"
BIN="/run/tailscale-kit/tailscaled"
SOCK="$DIR/run/tailscaled.sock"
PIDF="$DIR/run/tailscaled.pid"
MANUAL_STOP="$DIR/run/manual_stop"
STATE="$DIR/state/tailscaled.state"
LOG="$DIR/log/tailscaled.log"
mkdir -p "$DIR/run" "$DIR/state" "$DIR/log" /run/tailscale 2>/dev/null

exec 7>"$DIR/run/lifecycle.lock" || exit 1
flock -w 15 7 || exit 1
FOREGROUND=0
case "${1:-}" in --foreground|--service) FOREGROUND=1 ;; esac
if [ "${1:-}" != --service ] && { [ -e /service/teslalab-tailscale ] || [ -L /service/teslalab-tailscale ]; }; then
    case "${1:-}" in
        "") exec /bin/sh "$DIR/bin/service-control.sh" tailscale start 7>&- ;;
        --stop) exec /bin/sh "$DIR/bin/service-control.sh" tailscale stop 7>&- ;;
        --restart) exec /bin/sh "$DIR/bin/service-control.sh" tailscale restart 7>&- ;;
        --foreground) exit 0 ;;
        *) exit 2 ;;
    esac
fi

ts_owned() {
    case "$1" in ""|0*|*[!0-9]*) return 1 ;; esac
    case "$(readlink "/proc/$1/exe" 2>/dev/null)" in
        "$BIN"|"$BIN (deleted)") return 0 ;;
    esac
    return 1
}
stop_daemon() {
    if ts_owned "$pid"; then
        kill -TERM "$pid" || return 1
        n=0
        while ts_owned "$pid" && [ "$n" -lt 40 ]; do sleep 0.1; n=$((n+1)); done
        if ts_owned "$pid"; then
            kill -KILL "$pid" 2>/dev/null || true
            n=0
            while ts_owned "$pid" && [ "$n" -lt 10 ]; do sleep 0.1; n=$((n+1)); done
        fi
        if ts_owned "$pid"; then echo 'tailscaled still stopping'; return 1; fi
    elif [ -S "$SOCK" ] && pidof tailscaled >/dev/null 2>&1; then
        echo "unknown socket owner, keeping state"; return 1
    fi
    rm -f "$PIDF" "$SOCK"
    if [ "$(readlink /run/tailscale/tailscaled.sock 2>/dev/null)" = "$SOCK" ]; then
        rm -f /run/tailscale/tailscaled.sock
    fi
    echo "tailscaled stopped"
}
pid=$(cat "$PIDF" 2>/dev/null || true)
case "${1:-}" in
    --stop)
        # Persist user intent under the lifecycle lock before stopping.
        touch "$MANUAL_STOP" || { echo "cannot record manual stop" >&2; exit 1; }
        stop_daemon
        exit $? ;;
    --restart)
        # Check the existing binaries before interrupting a working connection.
        /bin/sh "$DIR/bin/stage-bins.sh" 7>&- || exit 1
        rm -f "$MANUAL_STOP" || exit 1
        stop_daemon || exit 1
        pid="" ;;
    --foreground) [ ! -f "$MANUAL_STOP" ] || exit 0 ;;
    --service) ;;
    "") rm -f "$MANUAL_STOP" || exit 1 ;;
    *) exit 2 ;;
esac
if [ "${1:-}" != --service ] && [ -f "$DIR/authorized_keys" ]; then
    /bin/sh "$DIR/bin/start-sshd.sh" 7>&- >/dev/null 2>&1 || echo 'SSHD not ready' >&2
fi
if ts_owned "$pid"; then
    [ -S "$SOCK" ] || { echo "tailscaled starting or unhealthy"; exit 1; }
    if [ "${1:-}" = --service ]; then
        echo "tailscaled is already running outside this service" >&2
        exit 1
    fi
    echo "tailscaled already running (pid $pid)"
    exit 0
fi
if pidof tailscaled >/dev/null 2>&1; then
    echo "existing tailscaled without confirmed ownership, keeping it"; exit 1
fi
rm -f "$SOCK" "$PIDF"
/bin/sh "$DIR/bin/stage-bins.sh" 7>&- || exit 1


set -- --state="$STATE" --socket="$SOCK" --port="${TS_PORT:-41641}"
if [ "${TS_MODE:-userspace}" = "userspace" ]; then
  set -- "$@" --tun=userspace-networking
  if [ -n "${TS_PROXY_PORT:-}" ] && [ "${TS_PROXY_PORT:-0}" != "0" ]; then
    set -- "$@" --socks5-server="127.0.0.1:${TS_PROXY_PORT}" --outbound-http-proxy-listen="127.0.0.1:${TS_PROXY_PORT}"
  fi
fi

if [ "$FOREGROUND" = "1" ]; then
  echo $$ > "$PIDF"
  ln -sf "$SOCK" /run/tailscale/tailscaled.sock 2>/dev/null || true
  exec "$BIN" "$@" 7>&-
fi

setsid "$BIN" "$@" 7>&- >>"$LOG" 2>&1 </dev/null &
PID=$!
echo "$PID" > "$PIDF"

# One readiness deadline inside the same lifecycle lock as stop/restart.
i=0
while [ "$i" -lt 100 ]; do
  if [ -S "$SOCK" ] && ts_owned "$PID"; then
    ln -sf "$SOCK" /run/tailscale/tailscaled.sock 2>/dev/null || true
    echo "tailscaled started (pid ${PID})"
    exit 0
  fi
  kill -0 "$PID" 2>/dev/null || break
  i=$((i + 1))
  sleep 0.1
done
kill -0 "$PID" 2>/dev/null || rm -f "$PIDF"
echo "tailscaled start failed:" >&2
tail -n 15 "$LOG" >&2 2>/dev/null
exit 1
