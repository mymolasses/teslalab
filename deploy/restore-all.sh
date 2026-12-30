#!/bin/sh
# restore-all.sh — 车机整机重启后一键满血恢复全部服务与补丁（保持 XPIN=1）
# 用法: /bin/sh /home/tesla/root-cockpit/restore-all.sh
set -e

echo "=== [1/7] TeslaLab 控制台与脚本同步 ==="
/bin/sh /home/tesla/root-cockpit/install-cockpit.sh --no-restart

echo "=== [2/7] TeslaHook (FSD 统计 App / Preload) ==="
/bin/sh /home/tesla/install_teslahook.sh --apply || true

echo "=== [3/7] 外区解锁 / 行车记录仪 / Apple Music 无损 / 特性配置 ==="
/bin/sh /home/tesla/patch_region_unlock.sh --apply || true
/bin/sh /home/tesla/patch_dashcam_limit.sh --apply || true
/bin/sh /home/tesla/patch_am_native.sh --apply || true
/bin/sh /home/tesla/apply_feature_norestart.sh || true

echo "=== [4/7] Tailscale 由 Supervisor 按已安装状态启动 ==="

echo "=== [5/7] 语音由控制台按用户配置恢复 ==="

echo "=== [6/7] 重启 QtCarVehicle / QtCarMediaServer 与拉起 CarPlay (统一重启 QtCar) ==="
sv restart qtcar-vehicle 2>&1 || true
sv restart qtcar-mediaserver 2>&1 || true
/bin/sh /home/tesla/start_allplay.sh

echo "=== [7/7] 恢复完成 ==="
echo -n "XPIN=" && cat /sys/kernel/security/xpin/enforce 2>/dev/null || true
free -m | head -n 2
