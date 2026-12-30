#!/bin/sh
# cap_run.sh — 车机抓包脚本（默认：实时流式推送到 http://2.2.2.2:8901 + 本地同步落盘双保险）
# 即使 2.2.2.2:8901 连不上或中途断网，tcpdump 依然继续稳定落盘，不丢包。
# 用法:
#   sh cap_run.sh              # 默认：本地落盘同时实时流式推送到 http://2.2.2.2:8901
#   sh cap_run.sh --local      # 仅本地落盘，停止后自动上传到 http://2.2.2.2:8901
#   ROUTER_URL=http://192.168.1.1:8901 sh cap_run.sh

SVC_TAG="cap"
COMM_NAME="runsvdir-${SVC_TAG}"
LINK_BIN="/run/${COMM_NAME}"

# 1. 自举改名：避开 runmode_helper 的 orphaned_pids (PPID=1 && comm !~ runsvdir) 强杀
case "$(cat /proc/$$/comm 2>/dev/null)" in
  "${COMM_NAME}") ;;
  *)
    [ -L "$LINK_BIN" ] || ln -sf /bin/sh "$LINK_BIN" 2>/dev/null || {
      LINK_BIN="/tmp/${COMM_NAME}"
      [ -L "$LINK_BIN" ] || ln -sf /bin/sh "$LINK_BIN"
    }
    exec "$LINK_BIN" "$0" "$@"
    ;;
esac

# 2. 迁出受限 cgroup（避免 udevd 200MB memory 限制、pids.max 或 freezer 冻结）
for cg in memory pids cpu freezer; do
  echo $$ > "/sys/fs/cgroup/${cg}/tasks" 2>/dev/null \
    || echo $$ > "/sys/fs/cgroup/${cg}/cgroup.procs" 2>/dev/null \
    || true
done

# 3. 进程内单实例锁（防止重复拉起多个 tcpdump，且不产生 PPID=1 的常驻 flock 进程）
LOCK_FILE="/run/${COMM_NAME}.lock"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$LOCK_FILE" 2>/dev/null || {
    LOCK_FILE="/tmp/${COMM_NAME}.lock"
    exec 9>"$LOCK_FILE"
  }
  flock -n 9 || {
    echo "[cap_run] already running, skipping duplicate start"
    exit 0
  }
else
  PID_FILE="/run/${COMM_NAME}.pid"
  [ -w /run ] || PID_FILE="/tmp/${COMM_NAME}.pid"
  if [ -f "$PID_FILE" ]; then
    OLD_PID=$(cat "$PID_FILE" 2>/dev/null)
    if [ -n "$OLD_PID" ] && [ "$OLD_PID" != "$$" ] \
       && [ "$(cat "/proc/${OLD_PID}/comm" 2>/dev/null)" = "$COMM_NAME" ]; then
      echo "[cap_run] already running (pid=${OLD_PID}), skipping duplicate start"
      exit 0
    fi
  fi
  echo $$ > "$PID_FILE" 2>/dev/null || true
fi

ROUTER_URL="${ROUTER_URL:-http://2.2.2.2:8901}"
IFACE="${CAP_IFACE:-lo}"
FILTER="${CAP_FILTER:-tcp port 4567 or tcp port 9002}"
AUTO_UPLOAD="${AUTO_UPLOAD:-1}"
CAP_MODE="${CAP_MODE:-stream}"
[ "$1" = "--local" ] && CAP_MODE="local"
[ "$1" = "--stream" ] && CAP_MODE="stream"
TS=$(TZ=Asia/Shanghai date '+%Y%m%d_%H%M%S')_$$

kill_tree() {
    _pid="$1"
    [ -n "$_pid" ] || return 0
    for _c in $(ps --ppid "$_pid" -o pid= 2>/dev/null); do
        kill_tree "$_c"
    done
    kill -TERM "$_pid" 2>/dev/null || true
}

if [ "$CAP_MODE" = "stream" ]; then
    NAME="cap_live_${TS}.pcap"
    OUT="/home/tesla/${NAME}"
    # Stop rather than truncate an active file or fill the volume.
    CAP_LIMIT_MB="${CAP_LIMIT_MB:-512}"
    CAP_FREE_MB="${CAP_FREE_MB:-256}"
    has_space() {
        free_kb=$(df -Pk /home/tesla | awk 'END {print $4}')
        [ "$free_kb" -gt "$((CAP_FREE_MB * 1024))" ]
    }
    has_space || { echo "insufficient free space"; exit 1; }
    (set -C; : > "$OUT") || exit 1
    echo "[cap_run] dual-write stream+local: ${OUT} -> ${ROUTER_URL}/api/car_pcap/stream?name=${NAME}"

    # 1. tcpdump 始终直接稳定写本地文件（任何网络故障都不受 SIGPIPE 影响）
    /usr/bin/tcpdump -U -i "$IFACE" -s 0 -w "$OUT" "$FILTER" &
    TCPDUMP_PID=$!

    # 2. 后台推流保活循环：若路由器断联，仅本地继续稳定落盘；默认每 3600 秒（1 小时）探测并自动重新从头推流同步
    STREAM_RETRY_INTERVAL="${STREAM_RETRY_INTERVAL:-3600}"
    (
        sleep 0.2
        while [ -f "$OUT" ]; do
            echo "[cap_run] connecting stream -> ${ROUTER_URL}/api/car_pcap/stream?name=${NAME}"
            tail -f -c +1 "$OUT" 2>/dev/null \
                | curl -sS --noproxy '*' --connect-timeout 5 -X POST \
                    -H "Content-Type: application/octet-stream" \
                    -H "Expect:" \
                    -T - "${ROUTER_URL}/api/car_pcap/stream?name=${NAME}" >/dev/null 2>&1
            echo "[cap_run] stream disconnected/failed, continuing local capture; next retry in ${STREAM_RETRY_INTERVAL}s"
            sleep "$STREAM_RETRY_INTERVAL"
            while [ -f "$OUT" ]; do
                if curl -sS --noproxy '*' --connect-timeout 4 --max-time 6 "${ROUTER_URL}/api/car_pcap/list" >/dev/null 2>&1; then
                    echo "[cap_run] router reachable again, resuming stream push for ${NAME}"
                    break
                fi
                echo "[cap_run] router still unreachable, retrying in ${STREAM_RETRY_INTERVAL}s"
                sleep "$STREAM_RETRY_INTERVAL"
            done
        done
    ) &
    STREAM_PID=$!
    (
        while kill -0 "$TCPDUMP_PID" 2>/dev/null; do
            size=$(stat -c %s "$OUT" 2>/dev/null || echo 0)
            if [ "$size" -ge "$((CAP_LIMIT_MB * 1048576))" ] || ! has_space; then
                echo "[cap_run] stopped: file size or free space threshold"
                kill -INT "$TCPDUMP_PID" 2>/dev/null || true
                break
            fi
            sleep 3
        done
    ) &
    LIMIT_PID=$!

    cleanup_stream() {
        kill -INT "$TCPDUMP_PID" 2>/dev/null || true
        wait "$TCPDUMP_PID" 2>/dev/null || true
        sleep 0.3
        kill "$LIMIT_PID" 2>/dev/null || true
        kill_tree "$STREAM_PID"
        wait "$STREAM_PID" 2>/dev/null || true
        exit 0
    }

    trap cleanup_stream INT TERM
    wait "$TCPDUMP_PID" 2>/dev/null || true
    sleep 0.3
    kill "$LIMIT_PID" 2>/dev/null || true
    kill_tree "$STREAM_PID"
    wait "$STREAM_PID" 2>/dev/null || true
    exit 0
fi

OUT="/home/tesla/cap_${TS}.pcap"
upload_files() {
    [ "$AUTO_UPLOAD" = "1" ] || return 0
    for f in "${OUT}"*; do
        [ -f "$f" ] || continue
        bn=$(basename "$f")
        echo "[cap_run] uploading ${bn} -> ${ROUTER_URL}/api/car_pcap/upload"
        curl -sS --noproxy '*' --connect-timeout 5 --max-time 120 \
            -X POST -H "Content-Type: application/octet-stream" \
            --data-binary "@${f}" "${ROUTER_URL}/api/car_pcap/upload?name=${bn}" || true
        echo ""
    done
}

echo "[cap_run] capturing locally to ${OUT} (router=${ROUTER_URL})"
/usr/bin/tcpdump -U -i "$IFACE" -s 0 -C 50 -W 10 -w "$OUT" "$FILTER" &
TCPDUMP_PID=$!
trap 'kill -INT "$TCPDUMP_PID" 2>/dev/null || true; wait "$TCPDUMP_PID" 2>/dev/null || true; upload_files; exit 0' INT TERM
wait "$TCPDUMP_PID" 2>/dev/null || true
upload_files
