#!/bin/sh
# uninstall-cockpit.sh — 一键无痕卸载并还原挂载
set -e

RUN_DIR="/run/cockpit"
WEBAPPS_TARGET="/usr/tesla/UI/assets/web-apps"

FC_RULE="-o lo -p tcp -d 127.0.0.1 --dport 4567 -m owner --uid-owner tesla -j DNAT --to-destination 127.0.0.1:14567"
while iptables -t nat -C OUTPUT $FC_RULE 2>/dev/null; do iptables -t nat -D OUTPUT $FC_RULE 2>/dev/null || break; done

if [ -f "${RUN_DIR}/supervisor.pid" ]; then
    OLD_SUP=$(cat "${RUN_DIR}/supervisor.pid" 2>/dev/null || true)
    [ -n "$OLD_SUP" ] && pkill -P "$OLD_SUP" 2>/dev/null || true
    [ -n "$OLD_SUP" ] && kill "$OLD_SUP" 2>/dev/null || true
fi
pkill -f "cockpit-supervisor.sh" >/dev/null 2>&1 || true
pkill -f "cockpit-exec-proxy.sh" >/dev/null 2>&1 || true
pkill -f "cockpit-netns-bridge" >/dev/null 2>&1 || true
pkill -f "cockpit-bridge.sock" >/dev/null 2>&1 || true
rm -f /tmp/cockpit-bridge.sock /tmp/rc_sup.lock /run/runsvdir-cockpit /tmp/runsvdir-cockpit

for vname in chromium-webapp-adapter.vars chromium-webapp-http.vars; do
    VPATH="/etc/sandbox.d/vars/${vname}"
    if grep -q " ${VPATH} " /proc/mounts 2>/dev/null; then
        umount "${VPATH}" || true
    fi
done

if grep -q " ${WEBAPPS_TARGET} " /proc/mounts 2>/dev/null; then
    umount "${WEBAPPS_TARGET}" || true
fi

rm -rf "${RUN_DIR}"
echo "已卸载并还原挂载，正在重启 qtcar..."
sv restart qtcar
