#!/bin/sh
# Address only explicitly registered service definitions belonging to this kit.
set -eu
KIT="/home/tesla/tailscale-kit"
case "${1:-}" in
    tailscale|sshd) name="teslalab-$1" ;;
    *) exit 2 ;;
esac
unit="/service/$name"
reference="$KIT/services/$name/run"
if [ ! -e "$unit" ] && [ ! -L "$unit" ]; then
    if [ "${2:-}" = mode ]; then echo legacy; exit 0; fi
    echo "未注册独立服务 $name" >&2
    exit 1
fi
if [ ! -f "$reference" ] || ! cmp -s "$reference" "$unit/run"; then
    if [ "${2:-}" = mode ]; then echo foreign; exit 0; fi
    echo "服务 $name 的归属无法确认，保留现有进程" >&2
    exit 1
fi
case "${2:-}" in
    mode) echo independent ;;
    status) sv status "$unit" ;;
    start|stop|restart)
        status=$(sv status "$unit") || exit 1
        if [ "$name" = teslalab-tailscale ]; then
            live_pids=$(pidof tailscaled 2>/dev/null || true)
        else
            live_pid=$(cat /run/tailscale-kit/sshd2222.pid 2>/dev/null || true)
            live_pids=""
            case "$live_pid" in
                ""|0*|*[!0-9]*) ;;
                *) if kill -0 "$live_pid" 2>/dev/null; then live_pids="$live_pid"; fi ;;
            esac
        fi
        manager_pid=$(printf '%s\n' "$status" | sed -n 's/^run: .*: (pid \([0-9][0-9]*\)).*/\1/p')
        for pid in $live_pids; do
            if [ "$pid" != "$manager_pid" ]; then
                echo "已有未由 $name 托管的实例，保留现有连接" >&2
                exit 1
            fi
        done
        case "$2" in
            start) sv up "$unit" ;;
            stop) sv down "$unit" ;;
            restart) sv restart "$unit" ;;
        esac ;;
    *) exit 2 ;;
esac
