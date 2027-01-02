# TeslaLab 车机开发与变更安全规范（Guardrails）

本文档沉淀自 TeslaLab 3.6.x–3.7.x 在实车（AMD MCU3 · 固件 `2026.26.200.11` · 内核 `5.4.302-INFOZ`）排查与演进中的硬性红线与最佳实践。**后续任何人工或 AI 修改本仓库代码、脚本或打包流程前，必须先逐条核对本规范。**

---

## 1. XPin 安全红线（防内核崩溃重启、防重启后服务失活）

### 红线 1：严禁以任何方式读取或写入 `/sys/kernel/security/xpin/exceptions`
- **实车事故**：在 `5.4.302-INFOZ` 内核上，直接 `cat`、`grep`、`echo >` 操作 `/sys/kernel/security/xpin/exceptions` 会触发内核 panic 导致车机立即重启。
- **强制规范**：所有业务脚本、安装脚本、诊断脚本和自动化测试中，**禁止出现任何读写 `/sys/kernel/security/xpin/exceptions` 的代码**。

### 红线 2：所有自定义二进制与 `.so` 必须统一通过 `xpin_register.sh` 安全注册
- **正确做法**：调用 `/run/cockpit/scripts/xpin_register.sh <path1> [path2 ...]`（或开发期 `deploy/scripts/xpin_register.sh`）。
- **底层机制**：
  1. 使用 `flock` 串行互斥，防止并发切换 `XPIN` 状态互相踩踏；
  2. 通过 `/sys/kernel/security/xpin/control` 的 `ioctl` 增量注册，注册完成后立即恢复 `XPIN=1`；
  3. 记账文件 `/run/.xpin_registered` 合并去重，并**自动合并保留**外部 `/run/xpin_libs.list` 与可选 `/home/tesla/xpin_preserve.list`，确保不冲掉其他第三方工具（如 `sshd`、外部隧道/脚本）的 XPin 白名单。

### 红线 3：严禁在业务脚本中用 `if [ -e "$XPIN_ENFORCE" ]; then exit 1; fi` 阻断服务或将 `xpin_register.sh` 置空
- **历史事故（3.6.3 → 3.7.0 修复）**：曾因担心冲突将 `xpin_register.sh` 改为 `exit 1` 并在各补丁脚本加上 `XPIN=1` 硬退出，导致车机重启后 Tailscale、无损音频、SO 区域解锁、`LD_PRELOAD`、SR 增强、Grok/豆包、行车记录仪、`gemini-proxy` 全部启动失败。
- **覆盖清单（必须保持安全注册）**：
  - `deploy/scripts/xpin_register.sh`（安全注册唯一入口）
  - `deploy/cockpit-supervisor.sh`（开机同步 `xpin_register.sh`，注册 `gemini-proxy`、`libunbuf.so`、`libwaketap.so`）
  - `deploy/install-cockpit.sh`（不覆盖用户已有第三方 `/home/tesla/xpin_register.sh`）
  - `deploy/scripts/patch_am_native.sh`（无损音频）
  - `deploy/scripts/install_teslahook.sh`（`LD_PRELOAD`）
  - `deploy/scripts/patch_region_unlock.sh`（SO 区域解锁）
  - `deploy/scripts/patch_sr_enhance.sh`（SR 增强）
  - `deploy/scripts/patch_grok_doubao.sh`（Grok / 豆包切换）
  - `deploy/scripts/patch_dashcam_limit.sh`（行车记录仪时长）
  - `deploy/tailscale-kit/bin/stage-bins.sh`（Tailscale 重启自恢复）
  - `deploy/scripts/start_remote_screen.sh`（远程控屏）
  - `deploy/scripts/start_allplay.sh`（CarPlay）

### 红线 4：保留运行态 inode 与外部网络进程
- 更新正在运行的二进制（尤其是 `tailscaled`、`sshd`、`gemini-proxy`、`node`）时，必须先写临时文件 `.new` → `chmod 755` → `mv -f` 原子替换 → 再调 `xpin_register.sh` 注册新 inode，**不要覆盖写入正在映射的二进制**，也**不要在 Tailscale SSH 会话里直接 `kill tailscaled`**。

---

## 2. Minijail + AppArmor + `LD_PRELOAD` 注入规范

以国区多麦唤醒 `libwaketap.so` 注入 `/usr/bin/wake-word` 为例：
1. **AppArmor 限制**：`wake-word` 的 AppArmor profile 禁止从 `/tmp/wake-word` 执行 `file_mmap`，也禁止在 `/dev/shm` 创建文件。
2. **标准注入路径**：
   - 将 `.so` 放到 `/run/<name>.so` 并通过 `xpin_register.sh` 注册；
   - `mount --bind` 到系统已放行的库路径（如 `/usr/lib/libnssckbi-testlib.so`）；
   - 将 `-b/usr/lib/libnssckbi-testlib.so,/usr/lib/libnssckbi-testlib.so` 追加在 `MINIJAIL_ARGS` 末尾（避免覆盖原有挂载参数）；
   - 共享环形缓冲 / 临时文件放到目标进程 AppArmor 允许读写的目录（如 `/tmp/wake-word/waketap.ring`）。

---

## 3. 语音、控车与 FSD 调用规范

1. **禁止盲信异步 D-Bus 返回**：
   - 车机 `com.tesla.CarAssistNavigationV2.navStartFSD` 等部分接口在量产固件中直接返回开发态错误（`Start FSD from park is only available in development builds`），但 D-Bus 发送本身不报错。
   - **规范**：关键控车动作（尤其是 FSD 启动）必须先读取原车 DataValue 做前置校验（如 `GUI_startFsdButtonState`、`GUI_startFsdButtonUnavailableReason`、`DAS_autopilotState`），触发原生生效链路（如 `GUI_startFsdButtonPressed` 置 `true` 后轮询并确保 `defer` 复位为 `false`），只有回读确认进入目标状态后才向语音助手返回成功。
2. **Gemini Live 车内 VAD 与防误打断默认配置（方案 A）**：
   - `startOfSpeechSensitivity: "START_SENSITIVITY_LOW"`（抗胎噪、风噪、咳嗽误打断）
   - `prefixPaddingMs: 250`（过滤瞬态杂音）
   - `silenceDurationMs: 400`（避免说话换气被提前切句并自我打断）
   - `endOfSpeechSensitivity: "END_SENSITIVITY_HIGH"`
   - 支持在 `config.json` 通过 `vad_silence_duration_ms` / `vad_prefix_padding_ms` / `vad_start_sensitivity` / `vad_end_sensitivity` / `vad_activity_handling`（如 `"NO_INTERRUPTION"`）按需覆写。
3. **国区豆包云端协议限制备忘**：
   - 国区 `assistant-api.prd.cnn1.vn.cloud.tesla.cn` 服务端硬隔离 `chat_mode=true`（仅聊天，不下发控车工具）与 `chat_mode=false`（16kHz 单轮控车，下发 `final=true` 会在 ~184ms 关闭原生 Grok 卡片）。不要再通过二改 `car-assist` 强行把豆包 `chat_mode` 改为 `false` 试图在原生 Grok 界面里控车。

---

## 4. 媒体无损与原厂页面保护规范

1. 任何覆盖 `/opt/media-webapp` 的挂载前，必须先检查原厂核心 HTML 入口是否存在；缺失时先安全卸载再从原厂目录初始化复制，防止遮挡原厂 QQ 音乐 / 网易云 / Apple Music。
2. `--restore` 时必须同步停止无损桥、卸载 `/opt/media-webapp` 覆盖挂载并清理 `/home/chromium-app/.cache/*`。

---

## 5. 发布前必跑验证清单

每次改动发版前必须完成以下全部检查：
1. **代码与测试**：
   - `cd gemini-proxy && go test ./...` 全部通过；
   - `python3 build.py`（含全部 Go/Python/Node 回归测试）全部通过；
   - `python3 package_variants.py` 生成三端安装包且校验无误。
2. **XPin 静态自检**：
   - 确认仓库内没有任何新增脚本读写 `/sys/kernel/security/xpin/exceptions`；
   - 确认没有在 `XPIN=1` 下无条件 `exit 1` 阻断服务的回归逻辑。
3. **实车验收（仅在 P 档停稳时执行）**：
   - 确认 `/sys/kernel/security/xpin/enforce` 保持 `1`；
   - 确认核心服务在线（`gemini-proxy`、`teslalab-keyword`、`wake-word`、`waketap.ring`、Tailscale、Web UI `18888`）；
   - 涉及双端发布的版本，同步推送 GitHub `main` + Release 与私有远端 VPS。
