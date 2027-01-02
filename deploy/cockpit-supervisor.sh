#!/bin/sh
# cockpit-supervisor.sh — Root Cockpit 常驻守护（PPID=1, comm=runsvdir-cockpit，免疫哨兵模式 runmode_helper 强杀）
# 所有子进程（socat 18889 / node 18888 / socat unix / netns 桥接）均作为其直接子进程运行（PPID != 1）

# 1. 移出 udevd 200MB 内存 cgroup 限制
echo $$ > /sys/fs/cgroup/memory/tasks 2>/dev/null || echo $$ > /sys/fs/cgroup/memory/cgroup.procs 2>/dev/null || true

# 2. 自举改名为 runsvdir-cockpit，避开 runmode_helper 的 orphaned_pids 清理
case "$(cat /proc/$$/comm 2>/dev/null)" in
  runsvdir*) ;;
  *)
    LINK="/run/runsvdir-cockpit"
    ln -sf /bin/sh "$LINK" 2>/dev/null || { LINK="/tmp/runsvdir-cockpit"; ln -sf /bin/sh "$LINK"; }
    exec "$LINK" "$0" "$@"
    ;;
esac

# 3. 单实例文件锁
exec 9>/tmp/rc_sup.lock
flock -n 9 || exit 0

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUN_DIR="/run/cockpit"
MERGED_DIR="${RUN_DIR}/webapps-merged"
WEBAPPS_TARGET="/usr/tesla/UI/assets/web-apps"
NODE_BIN="/opt/tesla-wmpf/bin/node"
[ -x "$NODE_BIN" ] || NODE_BIN=$(command -v node 2>/dev/null || echo "/opt/tesla-wmpf/bin/node")
PACKAGE_SWITCH_CONTRACT=1
PORT="18888"
EXEC_PORT="18889"

mkdir -p "${RUN_DIR}/scripts" "${MERGED_DIR}"
chmod 0755 "${RUN_DIR}" "${RUN_DIR}/scripts" "${MERGED_DIR}"
echo $$ > "${RUN_DIR}/supervisor.pid"
echo $$ > "${RUN_DIR}/network-owner.pid"

# 同步运行文件到 /run/cockpit
# Stage voice files atomically. Execution is governed by the existing system policy.
stage_voice_files() {
    dst=/run/gemini-proxy
    mkdir -p "$dst" || return 1
    for f in libunbuf.so gemini-proxy; do
        if [ -x "$dst/$f" ] && cmp -s "$SCRIPT_DIR/gemini-proxy/$f" "$dst/$f"; then continue; fi
        cp "$SCRIPT_DIR/gemini-proxy/$f" "$dst/$f.tmp.$$" &&
        chmod 755 "$dst/$f.tmp.$$" &&
        mv -f "$dst/$f.tmp.$$" "$dst/$f" || return 1
    done
    if [ -w /run ] && [ -f "$SCRIPT_DIR/gemini-proxy/libwaketap.so" ]; then
        if [ ! -x /run/libwaketap.so ] || ! cmp -s "$SCRIPT_DIR/gemini-proxy/libwaketap.so" /run/libwaketap.so; then
            cp "$SCRIPT_DIR/gemini-proxy/libwaketap.so" "/run/libwaketap.so.tmp.$$" &&
            chmod 755 "/run/libwaketap.so.tmp.$$" &&
            mv -f "/run/libwaketap.so.tmp.$$" /run/libwaketap.so || true
        fi
    fi
    for _xh in /home/tesla/xpin_register.sh "${RUN_DIR}/scripts/xpin_register.sh" "${SCRIPT_DIR}/scripts/xpin_register.sh"; do
        if [ -x "$_xh" ]; then
            /bin/sh "$_xh" "$dst/gemini-proxy" "$dst/libunbuf.so" /run/libwaketap.so >/dev/null 2>&1 || true
            break
        fi
    done
    if [ -x /run/libwaketap.so ] && [ -f /usr/lib/libnssckbi-testlib.so ] && [ -f /etc/wake-word.vars ]; then
        if ! grep -q " /usr/lib/libnssckbi-testlib.so " /proc/mounts 2>/dev/null; then
            mount --bind /run/libwaketap.so /usr/lib/libnssckbi-testlib.so 2>/dev/null || true
        fi
        if ! grep -q "libnssckbi-testlib.so" /etc/wake-word.vars 2>/dev/null; then
            cp -f /etc/wake-word.vars /run/wake-word.vars &&
            printf '\neval "$(declare -f RunSandbox | sed "s|MINIJAIL_ARGS --|MINIJAIL_ARGS -b/usr/lib/libnssckbi-testlib.so,/usr/lib/libnssckbi-testlib.so --|")"\nexport LD_PRELOAD=/usr/lib/libnssckbi-testlib.so\n' >> /run/wake-word.vars &&
            chmod 0644 /run/wake-word.vars &&
            mount --bind /run/wake-word.vars /etc/wake-word.vars 2>/dev/null &&
            sv restart /service/wake-word >/dev/null 2>&1 || true
        fi
    fi
}
for launcher in root-cockpit.mjs package-upgrade.mjs package-transaction.mjs; do
    cp "${SCRIPT_DIR}/$launcher" "${RUN_DIR}/.$launcher.$$" &&
        chmod 0644 "${RUN_DIR}/.$launcher.$$" &&
        mv -f "${RUN_DIR}/.$launcher.$$" "${RUN_DIR}/$launcher" || exit 1
done
if [ -f "${SCRIPT_DIR}/release.json" ]; then
    cp "${SCRIPT_DIR}/release.json" "${RUN_DIR}/.release.json.$$" &&
        chmod 0644 "${RUN_DIR}/.release.json.$$" &&
        mv -f "${RUN_DIR}/.release.json.$$" "${RUN_DIR}/release.json" || true
fi
stage_voice_files || echo "Gemini Proxy staging failed" >&2
if [ -f "${SCRIPT_DIR}/fc_payload.json" ] && [ ! -f /home/tesla/fc_payload.json ]; then
    cp -f "${SCRIPT_DIR}/fc_payload.json" /home/tesla/fc_payload.json
    chmod 0644 /home/tesla/fc_payload.json
fi
for f in xpin_register.sh apply_feature_norestart.sh cap_run.sh install_teslahook.sh start_allplay.sh start_remote_screen.sh patch_region_unlock.sh patch_dashcam_limit.sh patch_grok_doubao.sh patch_am_native.sh patch_sr_enhance.sh toolbox_ops.sh; do
    if [ -f "${SCRIPT_DIR}/scripts/${f}" ]; then
        cp -f "${SCRIPT_DIR}/scripts/${f}" "${RUN_DIR}/scripts/${f}"
        chmod 0755 "${RUN_DIR}/scripts/${f}"
    fi
done
if [ -f "${SCRIPT_DIR}/lib/libteslahook.so" ]; then
    mkdir -p "${RUN_DIR}/lib"
    cp -f "${SCRIPT_DIR}/lib/libteslahook.so" "${RUN_DIR}/lib/libteslahook.so"
    chmod 0755 "${RUN_DIR}/lib/libteslahook.so"
fi

# 生成无 AppArmor 限制的 root 执行代理脚本
cat > "${RUN_DIR}/cockpit-exec-proxy.sh" <<'EOF'
#!/bin/sh
IFS= read -r B64
CMD=$(printf '%s' "$B64" | base64 -d 2>/dev/null)
if [ -n "$CMD" ]; then
    /bin/sh -c "$CMD" 2>&1
    RC=$?
else
    RC=1
fi
printf '\n__RC_EXIT__:%d\n' "$RC"
EOF
chmod 0755 "${RUN_DIR}/cockpit-exec-proxy.sh"

# BEGIN wifi-observer
# One-time migration only. Never modify either bridge file or unmount an unknown overlay.
wifi_migrate() {
    wifi_target=/usr/bin/hostapd-bridge
    wifi_old=/run/hostapd-bridge
    wifi_result=no-overlay
    if ! [ -r /proc/mounts ]; then wifi_result=unknown; return; fi
    if grep -q " $wifi_target " /proc/mounts; then
        wifi_result=foreign-or-unknown
        [ "$wifi_old" -ef "$wifi_target" ] || return 0
        wifi_digest=$(sha256sum "$wifi_target" 2>/dev/null) || return 0
        case "${wifi_digest%% *}" in
            b51093edb84a1328f265ff6928e70ddce60085ddcecc8009894ff7693aa9cec1|\
            4500516c459402b21a3d5c3141115f27555ca7d9412582e09a963122bda31444|\
            519e75daebf77814260d955991235b6167f2192bfa15d8612b33f35a8081d960) ;;
            *) return 0 ;;
        esac
        wifi_result=legacy-busy
        if umount "$wifi_target" 2>/dev/null; then
            wifi_result=legacy-removed
            if grep -q " $wifi_target " /proc/mounts; then wifi_result=overlay-remains; fi
        fi
    fi
}

wifi_sample() {
    wifi_sta=wlan0
    wifi_ap=ap0
    [ -d /sys/class/net/wlan1 ] && wifi_ap=wlan1
    if [ -r /proc/net/vlan/config ]; then
        while IFS=' |	' read -r wifi_if wifi_vid wifi_dev; do
            # VLAN config uses variable spacing around pipes.
            case "$wifi_vid:$wifi_dev" in
                21:eth0) wifi_sta=$wifi_if ;;
                22:eth0) wifi_ap=$wifi_if ;;
            esac
        done < /proc/net/vlan/config
    fi
    wifi_state=
    for wifi_if in "$wifi_sta" "$wifi_ap"; do
        wifi_dir=/sys/class/net/$wifi_if
        wifi_op=missing; wifi_carrier=?
        if [ -d "$wifi_dir" ]; then
            read -r wifi_op 2>/dev/null < "$wifi_dir/operstate" || wifi_op=unknown
            read -r wifi_carrier 2>/dev/null < "$wifi_dir/carrier" || wifi_carrier=?
        fi
        wifi_state="$wifi_state $wifi_if=$wifi_op/$wifi_carrier"
    done
    wifi_window=none
    wifi_file=/usr/tesla/UI/apps/AllPlayView/wifi.resume
    if [ -s "$wifi_file" ]; then
        wifi_window=invalid
        if read -r wifi_fmt wifi_start wifi_extra < "$wifi_file" && read -r wifi_now wifi_other < /proc/uptime; then
            case "$wifi_start" in
                ''|*[!0-9]*|????????????*) ;;
                *) if [ "$wifi_fmt" = v1 ] && [ -z "$wifi_extra" ]; then
                    wifi_age=$(( ${wifi_now%%.*} - wifi_start ))
                    wifi_window=stale
                    if [ "$wifi_age" -ge 0 ] && [ "$wifi_age" -lt 30 ]; then wifi_window=recent; fi
                fi ;;
            esac
        fi
    fi
    wifi_state="migration=$wifi_result sta/ap$wifi_state resume=$wifi_window"
    [ "$wifi_state" != "${wifi_last:-}" ] || return 0
    wifi_log="$RUN_DIR/wifi-events.log"
    if [ -f "$wifi_log" ] && [ "$(wc -c < "$wifi_log")" -ge 65536 ]; then
        mv -f "$wifi_log" "$wifi_log.1" || return 0
    fi
    printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$wifi_state" >> "$wifi_log" && wifi_last=$wifi_state
}
# END wifi-observer
wifi_migrate
wifi_sample

ensure_mounts() {
    NEED_QTCAR_RELOAD=0
    if ! grep -q " ${WEBAPPS_TARGET} " /proc/mounts 2>/dev/null; then
        rm -rf "${MERGED_DIR:?}/"*
        cp -a "${WEBAPPS_TARGET}/." "${MERGED_DIR}/"
        cp -a "${SCRIPT_DIR}/custom.cockpit" "${MERGED_DIR}/"
        chmod -R a+rX "${MERGED_DIR}"
        chmod 0755 "${MERGED_DIR}/custom.cockpit/config"
        mount --bind "${MERGED_DIR}" "${WEBAPPS_TARGET}" 2>/dev/null || true
        NEED_QTCAR_RELOAD=1
    fi
    for vname in chromium-webapp-adapter.vars chromium-webapp-http.vars; do
        VPATH="/etc/sandbox.d/vars/${vname}"
        if [ -f "${VPATH}" ] && ! grep -q " ${VPATH} " /proc/mounts 2>/dev/null; then
            OUTV="${RUN_DIR}/${vname}"
            cp -f "${VPATH}" "${OUTV}"
            sed -i "s|-b/usr,/usr|-b/usr,/usr -b${MERGED_DIR},${WEBAPPS_TARGET}|g" "${OUTV}"
            chmod 0644 "${OUTV}"
            mount --bind "${OUTV}" "${VPATH}" 2>/dev/null || true
        fi
    done
    iptables -C CHROMIUM-APP -o lo -p tcp --dport "${PORT}" -j ACCEPT 2>/dev/null \
        || iptables -I CHROMIUM-APP 1 -o lo -p tcp --dport "${PORT}" -j ACCEPT 2>/dev/null || true
    # 允许 tesla 用户访问本机 14567 拦截代理，并开启防 FSD 降级精准引流
    iptables -C QTCAR -o lo -p tcp --dport 14567 -j ACCEPT 2>/dev/null \
        || iptables -I QTCAR 1 -o lo -p tcp --dport 14567 -j ACCEPT 2>/dev/null || true
    FC_RULE="-o lo -p tcp -d 127.0.0.1 --dport 4567 -m owner --uid-owner tesla -j DNAT --to-destination 127.0.0.1:14567"
    iptables -t nat -C OUTPUT $FC_RULE 2>/dev/null \
        || iptables -t nat -I OUTPUT 1 $FC_RULE 2>/dev/null || true
    # 纯 Wi-Fi 召唤放行：移除 WEBCAM 链对 summon-webcam (cgroup 65794) 走 wlan0 的 DROP
    while iptables -C WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null; do
        iptables -D WEBCAM -o wlan0 -m cgroup --cgroup 65794 -j DROP 2>/dev/null || break
    done
}

ensure_mounts
rm -f "${RUN_DIR}/remote-screen.mjs" "${RUN_DIR}/rs-ctrl.sh" "${RUN_DIR}/rs-stream.sh" "${RUN_DIR}/rs-touch.sh" 2>/dev/null || true

EXEC_PID=""
NODE_PID=""
UNIX_PID=""
GEMINI_PID=""

trim_log() {
    _lf="$1"
    [ -f "$_lf" ] || return 0
    _sz=$(stat -c "%s" "$_lf" 2>/dev/null || echo 0)
    if [ "${_sz:-0}" -gt 2097152 ]; then
        tail -c 204800 "$_lf" > "${_lf}.trim" 2>/dev/null && mv -f "${_lf}.trim" "$_lf.1" && : > "$_lf" || true
        rm -f "${_lf}.trim" 2>/dev/null || true
    fi
}

upgrade_lock_active() {
    _lk="$RUN_DIR/package-upgrade.lock"
    [ -d "$_lk" ] || return 1
    _has_pid=0
    for _owner in pid worker.pid; do
        if [ -r "$_lk/$_owner" ]; then
            _has_pid=1
            _lpid=$(tr -dc '0-9' < "$_lk/$_owner" 2>/dev/null || true)
            if [ -n "$_lpid" ] && kill -0 "$_lpid" 2>/dev/null; then
                return 0
            fi
        fi
    done
    if [ "$_has_pid" -eq 1 ]; then
        rm -rf "$_lk" 2>/dev/null || true
        return 1
    fi
    return 0
}

cleanup() {
    FC_RULE="-o lo -p tcp -d 127.0.0.1 --dport 4567 -m owner --uid-owner tesla -j DNAT --to-destination 127.0.0.1:14567"
    if ! upgrade_lock_active; then
        while iptables -t nat -C OUTPUT $FC_RULE 2>/dev/null; do iptables -t nat -D OUTPUT $FC_RULE 2>/dev/null || break; done
    fi
    [ -n "$EXEC_PID" ] && kill "$EXEC_PID" 2>/dev/null || true
    [ -n "$NODE_PID" ] && kill "$NODE_PID" 2>/dev/null || true
    [ -n "$UNIX_PID" ] && kill "$UNIX_PID" 2>/dev/null || true
    [ -n "$GEMINI_PID" ] && kill "$GEMINI_PID" 2>/dev/null || true
    if [ -r "$RUN_DIR/cockpit.pid" ]; then
        _cpid=$(tr -dc '0-9' < "$RUN_DIR/cockpit.pid" 2>/dev/null || true)
        case "$_cpid" in
            ""|0*|1) ;;
            *)
                case "$(readlink "/proc/$_cpid/fd/0" 2>/dev/null)" in
                    "$RUN_DIR/root-cockpit.mjs"|"$RUN_DIR/root-cockpit.mjs (deleted)")
                        kill -TERM "$_cpid" 2>/dev/null || true ;;
                esac ;;
        esac
    fi
    rm -f /tmp/cockpit-bridge.sock
    exit 0
}
trap cleanup INT TERM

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
# BEGIN console-worker
console_tick() {
    [ -z "$worker_pid" ] || return 0
    COCKPIT_PORT="$PORT" COCKPIT_EXEC_PORT="$EXEC_PORT" TESLA_HOME=/home/tesla COCKPIT_SCRIPTS="$SCRIPT_DIR/scripts" \
        "$NODE_BIN" --input-type=module <"$RUN_DIR/root-cockpit.mjs" >>"$RUN_DIR/cockpit.log" 2>&1 &
    worker_pid=$!
    echo "$worker_pid" >"$RUN_DIR/cockpit.pid"
}
# END console-worker
# BEGIN gemini-worker
gemini_tick() {
    proxy=/run/gemini-proxy/gemini-proxy
    mode=$(cat /run/cockpit/voice_mode 2>/dev/null | tr -d '\r\n ')
    req=$(cat /run/cockpit/voice_request 2>/dev/null)
    case "$req" in ''|*[!0-9]*) req=0 ;; esac
    age=$(( $(date +%s) - req ))
    if [ "$age" -ge 0 ] && [ "$age" -lt 45 ]; then mode=gemini; fi
    if [ -z "$worker_pid" ]; then
        for existing in $(pidof gemini-proxy 2>/dev/null); do
            if [ "$(readlink "/proc/$existing/exe" 2>/dev/null)" = "$proxy" ]; then worker_pid=$existing; break; fi
        done
    fi
    if [ -n "$worker_pid" ]; then
        exe=$(readlink "/proc/$worker_pid/exe" 2>/dev/null)
        case "$exe" in
            "$proxy"|"$proxy (deleted)")
                if [ "$mode" != gemini ] || [ "$exe" != "$proxy" ]; then
                    kill -TERM "$worker_pid" 2>/dev/null || :
                fi ;;
            *) worker_pid='' ;;
        esac
    elif [ "$mode" = gemini ] && [ -x "$proxy" ] && [ -s /run/gemini-proxy/config.json ]; then
        "$proxy" -config /run/gemini-proxy/config.json </dev/null >>/tmp/gemini-proxy.out 2>&1 &
        worker_pid=$!
    fi
}
# END gemini-worker
DC_TICK=0
NEXT_TRIM=0
TRIM_JOB=""
# BEGIN ssh-state
# Read-only tri-state check. Unknown ownership must not trigger a second launch.
ssh_state() {
    _sf=/run/tailscale-kit/sshd2222.pid
    [ -e "$_sf" ] || { echo stopped; return; }
    _sp=$(cat "$_sf" 2>/dev/null) || { echo unknown; return; }
    case "$_sp" in ""|0*|*[!0-9]*) echo unknown; return ;; esac
    [ -d "/proc/$_sp" ] || { echo stopped; return; }
    _se=$(readlink "/proc/$_sp/exe" 2>/dev/null) || { echo unknown; return; }
    case "$_se" in
        /usr/sbin/sshd|"/usr/sbin/sshd (deleted)") echo running ;;
        *) echo stale ;;
    esac
}
# END ssh-state
check_ssh() {
    [ ! -e /service/teslalab-sshd ] && [ ! -L /service/teslalab-sshd ] || return 0
    [ -f "$_ts_dir/bin/start-sshd.sh" ] && [ -f "$_ts_dir/authorized_keys" ] || return 0
    case "$(ssh_state)" in running|unknown) return 0 ;; esac
    /bin/sh "$_ts_dir/bin/start-sshd.sh" 9>&- >/dev/null 2>&1 &
}
# 主保活循环：所有子进程均保持 PPID=$$(runsvdir-cockpit)，永不孤儿化
while true; do
    # 1) socat 18889 root 执行代理
    if [ -z "$EXEC_PID" ] || ! kill -0 "$EXEC_PID" 2>/dev/null; then
        /usr/bin/socat "TCP-LISTEN:${EXEC_PORT},bind=127.0.0.1,reuseaddr,fork" "EXEC:/bin/sh ${RUN_DIR}/cockpit-exec-proxy.sh" >/dev/null 2>&1 &
        EXEC_PID=$!
    fi

    if [ -z "$NODE_PID" ] || ! kill -0 "$NODE_PID" 2>/dev/null; then
        watch_app console_tick &
        NODE_PID=$!
    fi

    # 3) Unix socket 桥接源 (18888 Cockpit)
    if [ -z "$UNIX_PID" ] || ! kill -0 "$UNIX_PID" 2>/dev/null || [ ! -S /tmp/cockpit-bridge.sock ]; then
        [ -n "$UNIX_PID" ] && kill "$UNIX_PID" 2>/dev/null || true
        rm -f /tmp/cockpit-bridge.sock
        /usr/bin/socat "UNIX-LISTEN:/tmp/cockpit-bridge.sock,fork,mode=0666" "TCP:127.0.0.1:${PORT}" >/dev/null 2>&1 &
        UNIX_PID=$!
    fi

    # 4) 自动穿透所有 /var/run/netns/chromium* 命名空间
    for ns in /var/run/netns/chromium*; do
        [ -e "$ns" ] || continue
        nsname=$(basename "$ns")
        if ! ip netns exec "$nsname" netstat -tln 2>/dev/null | grep -q ":${PORT} "; then
            ip netns exec "$nsname" /usr/bin/socat "TCP-LISTEN:${PORT},bind=127.0.0.1,reuseaddr,fork" "UNIX-CONNECT:/tmp/cockpit-bridge.sock" >/dev/null 2>&1 &
        fi
    done

    # 5) 行车记录仪 D/R 挡自动防卡暂停守护（每 ~12s 仅在 pause 文件存在时查一次挡位）
    DC_TICK=$((DC_TICK + 1))
    if [ $((DC_TICK % 4)) -eq 0 ] && [ -f /tmp/dashcam/pause ]; then
        _gear=$(/usr/local/bin/lv VAPI_shiftState 2>/dev/null || /usr/bin/lv VAPI_shiftState 2>/dev/null || dbus-send --system --print-reply --dest=com.tesla.Debug /Debug com.tesla.Debug.get_data_value string:'VAPI_shiftState' 2>/dev/null | awk -F'"' '/string /{print $2; exit}')
        _gear=$(printf '%s' "$_gear" | tr -d '"\r\n ')
        case "$_gear" in
            D|R|DRIVE|REVERSE|Drive|Reverse)
                rm -f /tmp/dashcam/pause
                sv restart /service/dashcam >/dev/null 2>&1 || true
                ;;
        esac
    fi

    # 6) Observe link transitions without controlling Wi-Fi or the hotspot.
    wifi_sample

    if [ -z "$GEMINI_PID" ] || ! kill -0 "$GEMINI_PID" 2>/dev/null; then
        watch_app gemini_tick &
        GEMINI_PID=$!
    fi

    # 8) 定期截断常驻 tmpfs 日志 + 清理残留临时包 + 辅助进程 OOM 分级保护（每 ~3 分钟执行一次）
    read -r _up _rest < /proc/uptime || _up=0
    _now=${_up%%.*}
    if [ "$NEXT_TRIM" -eq 0 ]; then NEXT_TRIM=$((_now + 180)); fi
    if [ "$_now" -ge "$NEXT_TRIM" ]; then
        NEXT_TRIM=$((_now + 180))
        if [ -z "$TRIM_JOB" ] || ! kill -0 "$TRIM_JOB" 2>/dev/null; then
            (
                trim_log "${RUN_DIR}/cockpit.log"
                trim_log "/tmp/gemini-proxy.out"
                trim_log "/tmp/allplay-tesla/media.log"
                trim_log "/tmp/allplay-tesla/rootd.log"
                trim_log "/home/tesla/tailscale-kit/log/tailscaled.log"
                trim_log "/run/remote-screen-rtc.log"
                find "${RUN_DIR}/staging" -maxdepth 1 \( -name "root-cockpit-deploy-*.tar.gz" -o -name "root-cockpit-full-*.tar.gz" -o -name "root-cockpit-tailscale-kit-*.tar.gz" \) -mmin +10 -delete 2>/dev/null || true
            ) 9>&- &
            TRIM_JOB=$!
        fi
        for _ap in $(pgrep -f "tailscaled|gemini-proxy|am-lossless-bridge|remote-screen-rtc" 2>/dev/null || true); do
            echo 800 > "/proc/${_ap}/oom_score_adj" 2>/dev/null || true
        done
    fi

    # 9) Tailscale / SSHD 哨兵免疫保活（首轮与每 ~30s 巡检；以 --foreground 作为 runsvdir-cockpit 直接子进程运行，PPID!=1 免疫 runmode_helper 强杀）
    if ! upgrade_lock_active && { [ "${DC_TICK}" -eq 1 ] || [ $((DC_TICK % 10)) -eq 0 ]; }; then
        _ts_dir="/home/tesla/tailscale-kit"
        if [ -e /service/teslalab-tailscale ] || [ -L /service/teslalab-tailscale ]; then
            check_ssh
        elif [ -f "$_ts_dir/bin/start-tailscaled.sh" ] && [ -s "$_ts_dir/state/tailscaled.state" ] && [ ! -f "$_ts_dir/run/manual_stop" ]; then
            _ts_pid=$(cat "$_ts_dir/run/tailscaled.pid" 2>/dev/null || true)
            _ts_alive=0
            case "$_ts_pid" in
                ""|0*|*[!0-9]*) ;;
                *)
                    case "$(readlink "/proc/$_ts_pid/exe" 2>/dev/null)" in
                        "/run/tailscale-kit/tailscaled"|"/run/tailscale-kit/tailscaled (deleted)") _ts_alive=1 ;;
                    esac ;;
            esac
            if [ "$_ts_alive" -eq 0 ] &&
                cmp -s "$_ts_dir/bin/start-tailscaled.sh" "$SCRIPT_DIR/tailscale-kit/bin/start-tailscaled.sh" &&
                cmp -s "$_ts_dir/bin/stage-bins.sh" "$SCRIPT_DIR/tailscale-kit/bin/stage-bins.sh"; then
                /bin/sh "$_ts_dir/bin/start-tailscaled.sh" --foreground 9>&- >>"$_ts_dir/log/tailscaled.log" 2>&1 </dev/null &
            else
                check_ssh
            fi
        else
            check_ssh
        fi
    fi

    # Background cleanup belongs to the page. Never stop shared Chromium.
    sleep 3
done
