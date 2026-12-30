#!/bin/sh
DIR="/home/tesla/tailscale-kit"
[ -f "$DIR/config.env" ] && . "$DIR/config.env"
TS="$DIR/bin/ts"
echo "== tailscale-kit =="
echo "DIR=$DIR MODE=${TS_MODE:-userspace} HOST=${TS_HOSTNAME:-tesla-mcu}"
if [ -f "$DIR/run/tailscaled.pid" ] && kill -0 "$(cat "$DIR/run/tailscaled.pid" 2>/dev/null)" 2>/dev/null; then
  echo "PID=$(cat "$DIR/run/tailscaled.pid") RUNNING"
else
  echo "PID=STOPPED"
fi
[ -S "$DIR/run/tailscaled.sock" ] && echo "SOCK=OK" || echo "SOCK=MISSING"
/bin/sh "$TS" status 2>&1 | head -n 12
/bin/sh "$TS" ip -4 2>&1 | head -n 4
