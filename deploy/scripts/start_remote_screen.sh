#!/bin/sh
# start_remote_screen.sh — AMD 硬件 H.264 WebRTC 远程控屏 (18890 HTTP + 18891 ICE-TCP)
# 用法: /bin/sh /home/tesla/start_remote_screen.sh [start|stop|status] [relay|fast|balanced|native]
set -e

ACTION="${1:-start}"
PROFILE_ARG="${2:-}"
PROFILE_FILE="/run/remote-screen-profile"
RTC_SRC="/home/tesla/root-cockpit/bin/remote-screen-rtc"
RTC_BIN="/run/remote-screen-rtc"
RTC_LOG="/run/remote-screen-rtc.log"

exec 6>/run/teslalab-rtc.lock
flock -w 5 6 || exit 1
case "$ACTION" in start|stop|restart|status|profile) ;; *) exit 2 ;; esac
if [ -n "$PROFILE_ARG" ]; then
    PROFILE="$PROFILE_ARG"
elif [ -f "$PROFILE_FILE" ]; then
    PROFILE=$(cat "$PROFILE_FILE" 2>/dev/null || echo "balanced")
else
    PROFILE="balanced"
fi
case "$PROFILE" in
    relay|fast|balanced|native) ;;
    *) [ "$ACTION" != profile ] || exit 2; PROFILE="balanced" ;;
esac

if [ "$ACTION" = profile ]; then
    # A previous RTC binary may serve HTML for unknown paths. Require HTTP 204.
    code=$(curl -sS --noproxy '*' --max-time 4 -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:18890/api/profile?profile=$PROFILE")
    [ "$code" = 204 ] || { echo "控屏服务未接受改档，请检查运行版本" >&2; exit 1; }
    echo "profile requested: $PROFILE"
    exit 0
fi

rtc_owned() {
    case "$(readlink "/proc/$1/exe" 2>/dev/null)" in
        "$RTC_BIN"|"$RTC_BIN (deleted)") return 0 ;;
    esac
    return 1
}
rtc_pids() {
    for pid in $(pidof remote-screen-rtc 2>/dev/null || true); do
        if rtc_owned "$pid"; then echo "$pid"; fi
    done
}
stop_all() {
    for p in $(rtc_pids); do
        rtc_owned "$p" || continue
        kill -TERM "$p" 2>/dev/null || true
        n=0
        while rtc_owned "$p" && [ "$n" -lt 30 ]; do sleep 0.1; n=$((n+1)); done
        if rtc_owned "$p"; then
            for gp in $(pgrep -P "$p" -x gst-launch-1.0 2>/dev/null || true); do
                kill -KILL "$gp" 2>/dev/null || true
            done
            kill -KILL "$p" 2>/dev/null || true
        fi
    done
}

if [ "$ACTION" = "stop" ]; then
    stop_all
    echo "remote-screen H.264 WebRTC stopped"
    exit 0
fi

if [ "$ACTION" = "status" ]; then
    echo "remote-screen-rtc: $(rtc_pids)"
    for pid in $(rtc_pids); do pgrep -P "$pid" -x gst-launch-1.0 || true; done
    curl -s --noproxy '*' http://127.0.0.1:18890/health 2>/dev/null || echo "health=down"
    echo ""
    exit 0
fi

if [ ! -s "$RTC_SRC" ]; then
    echo "missing remote-screen-rtc binary: $RTC_SRC" >&2
    exit 1
fi

stop_all
if [ ! -x "$RTC_BIN" ] || ! cmp -s "$RTC_SRC" "$RTC_BIN" 2>/dev/null; then
    cp -f "$RTC_SRC" "$RTC_BIN.new" && chmod 0755 "$RTC_BIN.new" && mv -f "$RTC_BIN.new" "$RTC_BIN" || exit 1
    if [ -x /home/tesla/xpin_register.sh ]; then
        /bin/sh /home/tesla/xpin_register.sh "$RTC_BIN" >/dev/null 2>&1 || true
    elif [ -f /run/cockpit/scripts/xpin_register.sh ]; then
        /bin/sh /run/cockpit/scripts/xpin_register.sh "$RTC_BIN" >/dev/null 2>&1 || true
    fi
fi

nohup "$RTC_BIN" \
    -http 127.0.0.1:18890 \
    -ice-tcp 127.0.0.1:18891 \
    -dev /dev/input/event2 \
    -mem-floor 1200 \
    -profile "$PROFILE" \
    6>&- >>"$RTC_LOG" 2>&1 </dev/null &
RTC_PID=$!

sleep 0.6
rtc_owned "$RTC_PID" || exit 1
echo 850 > "/proc/${RTC_PID}/oom_score_adj" 2>/dev/null || true
echo "H.264 WebRTC remote-screen ready on http://127.0.0.1:18890 (ice-tcp=18891, profile=${PROFILE}, pid=${RTC_PID})"
