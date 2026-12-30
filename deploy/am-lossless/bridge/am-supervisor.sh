#!/bin/sh
# am-supervisor.sh — 通过 /run/runsvdir-am 软链启动的常驻父进程
# 使 comm=runsvdir-am (PPID=1) 豁免 runmode_helper 跨哨兵强杀，
# 同时让 socat(18766) 与 node(18765) 作为其子进程 (PPID!=1) 并自动保活。

# 1. 移出 udevd 200MB 内存 cgroup 限制
echo $$ > /sys/fs/cgroup/memory/tasks 2>/dev/null || echo $$ > /sys/fs/cgroup/memory/cgroup.procs 2>/dev/null || true

# 2. 单实例文件锁
exec 9>/tmp/am_sup.lock
flock -n 9 || exit 0

NODE="/opt/tesla-wmpf/bin/node"
SOCAT="/usr/bin/socat"
BASE="/home/tesla/am-lossless"
SCRIPT="${BASE}/am-lossless-bridge.mjs"
USB_HANDLER="${BASE}/usb-http-handler.sh"
DATA="${BASE}/data"
LOG="${BASE}/bridge.log"

SOCAT_PID=""
NODE_PID=""

cleanup() {
    [ -n "${SOCAT_PID}" ] && kill "${SOCAT_PID}" 2>/dev/null || true
    [ -n "${NODE_PID}" ] && kill "${NODE_PID}" 2>/dev/null || true
    exit 0
}
trap cleanup TERM INT

start_socat() {
    if [ -x "${SOCAT}" ] && [ -f "${USB_HANDLER}" ]; then
        "${SOCAT}" "TCP-LISTEN:18766,bind=127.0.0.1,reuseaddr,fork" "EXEC:/bin/sh ${USB_HANDLER}" >/dev/null 2>&1 </dev/null &
        SOCAT_PID=$!
    fi
}

# BEGIN app-workers
# One child supervisor per app. Supervisors do not own networking or device policy.
watch_app() {
    worker_pid=''
    owner=$$
    finish_app() {
        if [ -n "$worker_pid" ]; then
            kill -TERM "$worker_pid" 2>/dev/null || :
            wait "$worker_pid" 2>/dev/null || :
        fi
        exit 0
    }
    trap finish_app TERM INT
    while kill -0 "$owner" 2>/dev/null; do
        if [ -n "$worker_pid" ] && ! kill -0 "$worker_pid" 2>/dev/null; then
            wait "$worker_pid" 2>/dev/null || :
            worker_pid=''
        fi
        "$1"
        sleep 3
    done
    finish_app
}
# END app-workers
# BEGIN music-worker
music_tick() {
    [ -z "$worker_pid" ] && [ -x "$NODE" ] && [ -f "$SCRIPT" ] || return 0
    AM_DATA_DIR="$DATA" "$NODE" --input-type=module <"$SCRIPT" >>"$LOG" 2>&1 &
    worker_pid=$!
}
# END music-worker
start_node() {
    watch_app music_tick &
    NODE_PID=$!
}

ensure_firewall() {
    if command -v iptables >/dev/null 2>&1; then
        iptables -C CHROMIUM-APP -o lo -p tcp -m multiport --dports 18765,18766 -j ACCEPT 2>/dev/null || \
            iptables -I CHROMIUM-APP 1 -o lo -p tcp -m multiport --dports 18765,18766 -j ACCEPT 2>/dev/null || true
    fi
}

trim_log() {
    _lf="$1"
    [ -f "$_lf" ] || return 0
    _sz=$(stat -c "%s" "$_lf" 2>/dev/null || echo 0)
    if [ "${_sz:-0}" -gt 2097152 ]; then
        tail -c 204800 "$_lf" > "${_lf}.trim" 2>/dev/null && cat "${_lf}.trim" > "$_lf" 2>/dev/null || true
        rm -f "${_lf}.trim" 2>/dev/null || true
    fi
}

ensure_firewall
start_socat
start_node

AM_TICK=0
while true; do
    sleep 3
    AM_TICK=$((AM_TICK + 1))
    ensure_firewall
    if [ -n "${SOCAT_PID}" ] && ! kill -0 "${SOCAT_PID}" 2>/dev/null; then
        start_socat
    elif [ -z "${SOCAT_PID}" ]; then
        start_socat
    fi
    if [ -n "${NODE_PID}" ] && ! kill -0 "${NODE_PID}" 2>/dev/null; then
        start_node
    elif [ -z "${NODE_PID}" ]; then
        start_node
    fi
    if [ $((AM_TICK % 60)) -eq 0 ]; then
        trim_log "${LOG}"
    fi
done
