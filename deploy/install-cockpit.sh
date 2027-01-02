#!/bin/sh
# install-cockpit.sh — 零根分区修改部署 Root Cockpit (runsvdir-cockpit 守护版，防哨兵强杀)
# 用法: sh /home/tesla/root-cockpit/install-cockpit.sh [--no-restart]
set -e

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
RUN_DIR="/run/cockpit"
MERGED_DIR="${RUN_DIR}/webapps-merged"
WEBAPPS_TARGET="/usr/tesla/UI/assets/web-apps"
PORT="18888"
case "${1:-}" in
    --offline-upgrade|--recover-offline) exec sh "$SCRIPT_DIR/admin-upgrade.sh" "$1";;
    --bootstrap-upgrade|--recover-upgrade|--no-restart|'') ;;
    *) echo "未知安装参数，已停止" >&2; exit 2;;
esac
if [ "${1:-}" = "--recover-upgrade" ]; then
    NODE_BIN=/opt/tesla-wmpf/bin/node
    [ -x "$NODE_BIN" ] || NODE_BIN=$(command -v node)
    exec "$NODE_BIN" "$SCRIPT_DIR/package-upgrade.mjs" --recover
fi
if [ "${1:-}" = "--bootstrap-upgrade" ]; then
    NODE_BIN=/opt/tesla-wmpf/bin/node
    [ -x "$NODE_BIN" ] || NODE_BIN=$(command -v node)
    exec "$NODE_BIN" "$SCRIPT_DIR/package-upgrade.mjs" --bootstrap "$SCRIPT_DIR"
fi
NO_RESTART=0
[ "${1:-}" = "--no-restart" ] && NO_RESTART=1

# Validate the complete release before stopping the current service.
for f in tailscale-kit/bin/kit.sha256 tailscale-kit/bin/install-kit.sh tailscale-kit/bin/stage-bins.sh tailscale-kit/bin/start-tailscaled.sh tailscale-kit/bin/start-sshd.sh tailscale-kit/bin/manager.version gemini-proxy/gemini-proxy gemini-proxy/libunbuf.so root-cockpit.mjs index.html cockpit-supervisor.sh custom.cockpit/config am-lossless/bridge/start-am-lossless.sh; do
    [ -s "$SCRIPT_DIR/$f" ] || { echo "安装包不完整: $f"; exit 1; }
done
expected=$(sed -n "s/^const TESLALAB_VERSION = '\\([^']*\\)';/\\1/p" "$SCRIPT_DIR/root-cockpit.mjs")
[ -n "$expected" ] || { echo "缺少版本号"; exit 1; }
echo "=== [1/4] 清理旧实例 ==="
if [ -f "${RUN_DIR}/supervisor.pid" ]; then
    OLD_SUP=$(cat "${RUN_DIR}/supervisor.pid" 2>/dev/null || true)
    case "$OLD_SUP" in
        ""|0*|*[!0-9]*) ;;
        *)
            if tr '\0' '\n' < "/proc/$OLD_SUP/cmdline" 2>/dev/null |
                grep -Eq '(^|/)cockpit-supervisor[.]sh$'; then
                # Only retire known local workers. Other children may carry the login session.
                for child in $(pgrep -P "$OLD_SUP" 2>/dev/null || true); do
                    case "$(readlink "/proc/$child/exe" 2>/dev/null)" in
                        /usr/bin/socat)
                            if tr '\0' '\n' < "/proc/$child/cmdline" 2>/dev/null |
                                grep -Eq '(^|/)(cockpit-bridge[.]sock|cockpit-exec-proxy[.]sh)$|^UNIX-LISTEN:/tmp/cockpit-bridge[.]sock(,|$)'; then
                                kill -TERM "$child" 2>/dev/null || true
                            fi ;;
                    esac
                done
                kill -KILL "$OLD_SUP" 2>/dev/null || true
            fi ;;
    esac
fi
if [ -f "${RUN_DIR}/cockpit.pid" ]; then
    OLD_PID=$(cat "${RUN_DIR}/cockpit.pid" 2>/dev/null || true)
    case "$OLD_PID" in
        ""|0*|*[!0-9]*) ;;
        *)
            case "$(readlink "/proc/$OLD_PID/fd/0" 2>/dev/null)" in
                "${RUN_DIR}/root-cockpit.mjs"|"${RUN_DIR}/root-cockpit.mjs (deleted)")
                    kill -TERM "$OLD_PID" 2>/dev/null || true ;;
            esac ;;
    esac
fi
rm -f "${RUN_DIR}/supervisor.pid" "${RUN_DIR}/cockpit.pid" /tmp/rc_sup.lock /tmp/cockpit-bridge.sock /tmp/media9000-bridge.sock
rm -rf "${SCRIPT_DIR}/custom.spotify" /home/tesla/root-cockpit/custom.spotify 2>/dev/null || true
sleep 0.4

echo "=== [2/4] 重新合并挂载 web-apps、同步脚本与沙箱 vars ==="
mkdir -p "${RUN_DIR}/scripts" "${MERGED_DIR}"
chmod 0755 "${RUN_DIR}" "${RUN_DIR}/scripts" "${MERGED_DIR}"

# 强制同步最新脚本与配置到 /home/tesla，防止旧脚本残留干扰
for f in xpin_register.sh apply_feature_norestart.sh cap_run.sh install_teslahook.sh start_allplay.sh start_remote_screen.sh patch_region_unlock.sh patch_dashcam_limit.sh patch_grok_doubao.sh patch_am_native.sh patch_sr_enhance.sh toolbox_ops.sh; do
    if [ -f "${SCRIPT_DIR}/scripts/${f}" ]; then
        if [ "$f" = xpin_register.sh ] && { [ -e "/home/tesla/${f}" ] || [ -L "/home/tesla/${f}" ]; } && ! grep -q "does not manage XPin" "/home/tesla/${f}" 2>/dev/null; then
            echo "  -> preserved /home/tesla/${f}"
        else
            cp -f "${SCRIPT_DIR}/scripts/${f}" "/home/tesla/${f}"
            chmod 0755 "/home/tesla/${f}"
            chown tesla:tesla "/home/tesla/${f}" 2>/dev/null || true
        fi
        cp -f "${SCRIPT_DIR}/scripts/${f}" "${RUN_DIR}/scripts/${f}"
        chmod 0755 "${RUN_DIR}/scripts/${f}"
        echo "  -> staged ${RUN_DIR}/scripts/${f}"
    fi
done
if [ -f "${SCRIPT_DIR}/fc_payload.json" ] && [ ! -e /home/tesla/fc_payload.json ]; then
    cp -f "${SCRIPT_DIR}/fc_payload.json" "/home/tesla/fc_payload.json"
    chmod 0644 "/home/tesla/fc_payload.json"
    chown tesla:tesla "/home/tesla/fc_payload.json" 2>/dev/null || true
    echo "  -> synced /home/tesla/fc_payload.json"
fi
if [ -d "${SCRIPT_DIR}/tailscale-kit/bin" ]; then
    mkdir -p /home/tesla/tailscale-kit/bin /home/tesla/tailscale-kit/state /home/tesla/tailscale-kit/run /home/tesla/tailscale-kit/log
    for tsf in tailscale tailscaled kit.sha256 install-kit.sh stage-bins.sh ts start-sshd.sh start-tailscaled.sh stop-tailscaled.sh status.sh service-control.sh; do
        case "$tsf" in
            tailscale|tailscaled)
                [ ! -e "/home/tesla/tailscale-kit/bin/${tsf}" ] && [ ! -L "/home/tesla/tailscale-kit/bin/${tsf}" ] || continue ;;
        esac
        if [ -f "${SCRIPT_DIR}/tailscale-kit/bin/${tsf}" ]; then
            if [ -x "/home/tesla/tailscale-kit/bin/${tsf}" ] && cmp -s "${SCRIPT_DIR}/tailscale-kit/bin/${tsf}" "/home/tesla/tailscale-kit/bin/${tsf}"; then continue; fi
            cp -f "${SCRIPT_DIR}/tailscale-kit/bin/${tsf}" "/home/tesla/tailscale-kit/bin/${tsf}.new"
            chmod 0755 "/home/tesla/tailscale-kit/bin/${tsf}.new"
            mv -f "/home/tesla/tailscale-kit/bin/${tsf}.new" "/home/tesla/tailscale-kit/bin/${tsf}"
        fi
    done
    if [ -f "${SCRIPT_DIR}/tailscale-kit/bin/manager.version" ]; then
        if [ ! -f /home/tesla/tailscale-kit/bin/manager.version ] || ! cmp -s "${SCRIPT_DIR}/tailscale-kit/bin/manager.version" /home/tesla/tailscale-kit/bin/manager.version; then
            cp -f "${SCRIPT_DIR}/tailscale-kit/bin/manager.version" /home/tesla/tailscale-kit/bin/manager.version.new
            chmod 0644 /home/tesla/tailscale-kit/bin/manager.version.new
            mv -f /home/tesla/tailscale-kit/bin/manager.version.new /home/tesla/tailscale-kit/bin/manager.version
        fi
    fi
    if [ -f "${SCRIPT_DIR}/tailscale-kit/config.env.default" ] && [ ! -f /home/tesla/tailscale-kit/config.env ]; then
        cp -f "${SCRIPT_DIR}/tailscale-kit/config.env.default" /home/tesla/tailscale-kit/config.env
        chmod 0600 /home/tesla/tailscale-kit/config.env
    fi
    for name in teslalab-tailscale teslalab-sshd; do
        source="${SCRIPT_DIR}/tailscale-kit/services/$name"
        reference="/home/tesla/tailscale-kit/services/$name"
        [ -f "$source/run" ] || continue
        mkdir -p "$reference"
        # Published service entry points stay stable across kit upgrades.
        if [ ! -e "$reference/run" ] && [ ! -L "$reference/run" ]; then
            cp "$source/run" "$reference/run"
            chmod 0755 "$reference/run"
        fi
        [ -e "$reference/down" ] || cp "$source/down" "$reference/down"
    done
    echo "  -> synced /home/tesla/tailscale-kit (existing state & keys preserved)"
fi
if [ -f /home/tesla/apply_feature_config.sh ]; then
    mv -f /home/tesla/apply_feature_config.sh /home/tesla/apply_feature_config.sh.obsolete 2>/dev/null || true
    echo "  -> archived obsolete /home/tesla/apply_feature_config.sh"
fi

# Keep the old directory until the new copy has mounted successfully.
stage=$(mktemp -d "$RUN_DIR/webapps-stage.XXXXXX")
was_mounted=0
if grep -q " ${WEBAPPS_TARGET} " /proc/mounts 2>/dev/null; then
    umount "$WEBAPPS_TARGET" || exit 1
    was_mounted=1
fi
rollback_webapps() {
    if [ -d "$stage/previous" ]; then
        if [ -d "$MERGED_DIR" ]; then mv "$MERGED_DIR" "$stage/failed"; fi
        mv "$stage/previous" "$MERGED_DIR"
    fi
    if [ "$was_mounted" = 1 ]; then mount --bind "$MERGED_DIR" "$WEBAPPS_TARGET"; fi
}
trap rollback_webapps EXIT
mkdir "$stage/next"
cp -a "$WEBAPPS_TARGET/." "$stage/next/"
cp -a "$SCRIPT_DIR/custom.cockpit" "$stage/next/"
chmod -R a+rX "$stage/next"
chmod 0755 "$stage/next/custom.cockpit/config"
mv "$MERGED_DIR" "$stage/previous"
mv "$stage/next" "$MERGED_DIR"
mount --bind "$MERGED_DIR" "$WEBAPPS_TARGET"
trap - EXIT
rm -rf "${stage:?}/previous"
rmdir "$stage"
echo "  -> mounted ${MERGED_DIR} -> ${WEBAPPS_TARGET}"

for vname in chromium-webapp-adapter.vars chromium-webapp-http.vars; do
    VPATH="/etc/sandbox.d/vars/${vname}"
    if [ -f "${VPATH}" ]; then
        if grep -q " ${VPATH} " /proc/mounts 2>/dev/null; then
            umount "${VPATH}" 2>/dev/null || true
        fi
        OUTV="${RUN_DIR}/${vname}"
        cp -f "${VPATH}" "${OUTV}"
        sed -i "s|-b/usr,/usr|-b/usr,/usr -b${MERGED_DIR},${WEBAPPS_TARGET}|g" "${OUTV}"
        chmod 0644 "${OUTV}"
        mount --bind "${OUTV}" "${VPATH}"
        echo "  -> patched sandbox vars: ${VPATH}"
    fi
done

echo "=== [3/4] 同步 gemini-proxy + 启动 runsvdir-cockpit ==="
mkdir -p /run/gemini-proxy
if [ -f "${SCRIPT_DIR}/gemini-proxy/gemini-proxy" ]; then
    if [ ! -x /run/gemini-proxy/gemini-proxy ] || ! cmp -s "${SCRIPT_DIR}/gemini-proxy/gemini-proxy" /run/gemini-proxy/gemini-proxy; then
        cp -f "${SCRIPT_DIR}/gemini-proxy/gemini-proxy" /run/gemini-proxy/gemini-proxy.new
        chmod 0755 /run/gemini-proxy/gemini-proxy.new
        mv -f /run/gemini-proxy/gemini-proxy.new /run/gemini-proxy/gemini-proxy
        echo "  -> synced /run/gemini-proxy/gemini-proxy"
    fi
fi
if [ -f "${SCRIPT_DIR}/gemini-proxy/libunbuf.so" ]; then
    if [ ! -f /run/gemini-proxy/libunbuf.so ] || ! cmp -s "${SCRIPT_DIR}/gemini-proxy/libunbuf.so" /run/gemini-proxy/libunbuf.so; then
        cp -f "${SCRIPT_DIR}/gemini-proxy/libunbuf.so" /run/gemini-proxy/libunbuf.so.new
        chmod 0755 /run/gemini-proxy/libunbuf.so.new
        mv -f /run/gemini-proxy/libunbuf.so.new /run/gemini-proxy/libunbuf.so
        echo "  -> synced /run/gemini-proxy/libunbuf.so"
    fi
fi
chmod 0755 "${SCRIPT_DIR}/cockpit-supervisor.sh"
setsid /bin/sh "${SCRIPT_DIR}/cockpit-supervisor.sh" </dev/null >/dev/null 2>&1 &
sleep 1.2

SUP_PID=$(cat "${RUN_DIR}/supervisor.pid" 2>/dev/null || true)
echo "  -> supervisor pid=${SUP_PID}"

echo "=== [4/4] 健康检查 ==="
if command -v curl >/dev/null 2>&1; then
    ready=0
    for i in 1 2 3; do
        status=$(curl -fsS --max-time 10 --noproxy '*' "http://127.0.0.1:${PORT}/api/status" || true)
        if printf '%s' "$status" | grep -Fq "\"version\":\"$expected\""; then
            ready=1
            break
        fi
        sleep 1
    done
    [ "$ready" = 1 ] || { echo "控制台未就绪，停止后续重启。请检查日志并按说明回退"; exit 1; }
    echo "TeslaLab $expected 已就绪"
else
    echo "缺少 curl，未验证服务版本"
fi

if [ "$NO_RESTART" -eq 0 ]; then
    echo "正在重启 qtcar 刷新程序面板图标..."
    sv restart qtcar
else
    echo "已跳过重启 (--no-restart)。确认无误后执行: sv restart qtcar"
fi
echo "完成！"
