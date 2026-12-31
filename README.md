# TeslaLab (`root-cockpit`)

TeslaLab 车载控制台源码与部署包（当前版本 **`3.5.0`**）。

> **使用须知（必读）**
>
> - **固件兼容性**：本项目当前**仅在本人实车固件 `2026.26.200.11`（AMD MCU3 / `5.4.302-INFOZ`）上验证适配**。**其他任何固件版本（或 Intel MCU2）请勿直接套用二进制补丁或偏移**，必须先备份、比对自身原车二进制特征与偏移后再自行适配。
> - **操作前提**：所有安装、升级、补丁挂载与服务重启操作均需在**车辆停稳并挂入 P 挡**后执行。
> - **XPin 内核红线**：Tesla `5.4.302-INFOZ` 内核对 `open("/sys/kernel/security/xpin/exceptions")` 存在栈溢出 Panic Bug（`xpin_sb_collect_exceptions` / `dentry_path`）。本项目自 `3.4.7` 起已彻底移除所有对该伪文件的读取，统一改用 `/run/.xpin_registered`（`路径:inode`）本地内存盘记账，严禁在自行修改脚本时重新读取 `/sys/kernel/security/xpin/exceptions`。
> - **轻量版与可选组件**：自 `3.4.8` 起主发布包（`root-cockpit-deploy-<ver>.tar.gz`，约 **`11M`**）不再包含 `tailscale` / `tailscaled` 二进制，仅保留 `tailscale-kit/bin/*.sh` 管理脚本；独立固定组件包 `tailscale-kit-amd64-1.106.6.tar.gz`（`39M`）单独挂在 Release `tailscale-1.106.6`，控制台内支持检测未安装时一键下载部署。
> - **隐私与安全**：本仓库不包含任何个人凭证、API Key、MFi 证书、Tailscale 密钥/状态文件、SSH 密钥或车辆位置信息。

---

## AI 一键适配提示词（可直接复制发给你的 AI）

如果你使用的是其他固件版本，或者想先评估是否要启用本项目中的某项功能，把下面整段复制发给你的 AI（配合你车机的只读 SSH 访问或导出的原车二进制/脚本）：

````text
请参考 GitHub 仓库 https://github.com/mymolasses/teslalab 的最新代码与脚本，帮我为我的车机做安全适配分析。请严格按以下原则执行：

1. 【先只读分析，未经我确认不要写入】
   - 先读取我车机的固件版本、MCU 架构（AMD/Intel）、内核版本、当前 XPIN 状态、当前已挂载/已修改的 bind-mount 列表与 runit 服务状态。
   - 备份我即将修改的原车配置与 DataValue 基线到 /home/tesla/ 下（不要修改只读根分区）。

2. 【逐项对照原车差异，而不是盲套偏移】
   - 本仓库目前仅适配 2026.26.200.11（AMD MCU3）。
   - 对每一项二进制补丁（deploy/scripts/patch_region_unlock.sh、patch_dashcam_limit.sh、patch_sr_enhance.sh、patch_am_native.sh、patch_grok_doubao.sh）和 LD_PRELOAD 钩子（src/hook/libteslahook.c），请先在我车机的原厂二进制上校验：目标符号、指令字节序列（orig hex）、code cave 空闲 padding（0xcc）和跳转相对偏移是否完全匹配。
   - 如果我的车机原厂版本不一致，请重新反汇编定位对应符号与新偏移，并用 objdump 逐条核对后再给出 patch 方案。

3. 【安全红线】
   - 全程保持 XPIN=1，严禁读取 /sys/kernel/security/xpin/exceptions（部分 Tesla 内核 open 该伪文件会触发 xpin_sb_collect_exceptions 栈溢出 Kernel Panic），去重请使用本地 /run/.xpin_registered（路径:inode）。
   - 所有涉及重启 QtCar / QtCarServer 的操作必须先确认车辆处于 P 挡。
   - 不要覆盖我车机已有的 API Key、Tailscale 登录态、SSH 密钥、cockpit_cfg.json。

4. 【输出给我审阅】
   - 请按「可直接复用 / 需要重新适配偏移 / 建议跳过 / 存在风险」四类列出完整对照表。
   - 经我确认后再按模块逐项写入、应用并做回读校验与回归检查。
````

---

## 完整功能清单（分级总览）

### 1. 控制台与运行架构
- **1.1 车载 Web 控制台**（`src/ui/index.html`、`deploy/root-cockpit.mjs`）
  - 融合 / 分栏双布局、日夜主题切换、高对比车载交互、Bento 总览卡片。
  - 原生 `custom.cockpit` WebApp 零根分区挂载（bind-mount `web-apps` 与沙箱 `chromium-webapp-*.vars`）。
  - 快捷终端、命令历史、系统与服务监控（全部 runit 服务 + 递归进程树 RSS 内存排序，自动过滤失效软链）。
- **1.2 常驻守护与单项维护**（`cockpit-supervisor.sh`、`tl-service`）
  - `runsvdir-cockpit` 常驻守护，免疫哨兵模式强杀，支持 `console` / `music` / `gemini` 独立状态查询、重载与热升级（自动备份与回滚）。
  - `pkill` 安全字符类匹配，避免误杀外部 SSH 会话。
- **1.3 XPin 安全白名单记账**（`deploy/scripts/xpin_register.sh`）
  - 使用本地 `/run/.xpin_registered`（`路径:inode`）去重记账，彻底杜绝读取 `/sys/kernel/security/xpin/exceptions` 触发的 Kernel Panic。
  - 同文件自动跳过不抢锁不切 `XPIN=0`；覆盖替换或重启后自动补注册。
- **1.4 轻量化发布与一键部署**
  - 主包 `root-cockpit-deploy-<ver>.tar.gz`（**`11M`**），不含 `tailscale` / `tailscaled` 二进制。
  - 独立固定组件包 `tailscale-kit-amd64-1.106.6.tar.gz`（`39M`），按需下载复用。
  - 安装脚本 `install-cockpit.sh` 自动双写同步 12 个运行脚本到 `/home/tesla/` 与 `/run/cockpit/scripts/`，并自动同步 `/run/gemini-proxy/gemini-proxy` 及补注册 XPin。

### 2. FSD 与 APE 智驾管理
- **2.1 APE / APEB 授权状态监控**（`/api/fsd/ape/status`）
  - 实时读取主节点 `ape:8901` 与备节点 `ape-b:8901` 的生效等级、永久/覆盖配置、硬件版本、配置源、触发时间与到期时间。
- **2.2 一键触发配置刷新**（`/api/fsd/ape/update`）
  - 唤醒 AP 并向 APE / APEB 发送 `/settings/update` 拉取最新配置，内置两次确认防误触弹窗。
- **2.3 屏蔽 FSD / APE 同步开关**（`/api/fsd/ape/sync`）
  - 一键停止/恢复 `service-shell` 与 `odin-engine` 服务（`sv stop/start`），实时展示徽章（`同步运行中` / `部分屏蔽` / `同步已屏蔽`）与两个服务的各自运行状态。
- **2.4 FSD / Feature 批量配置管理**（`apply_feature_norestart.sh`）
  - 置顶核心 DataValue 实时状态与全部 85 项下发选项浏览、免重启 DB+DV 一键应用、DB 备份还原。

### 3. 召唤与地区解锁补丁（`patch_region_unlock.sh` · `14/14`）
- **3.1 智能召唤距离与范围解锁**
  - `SmartSummonLeashTravel` 与 `SmartSummonLeashProximity` 提升至 `1000.0f`（`libQtCarGUI.so.1.0.0`）。
  - 跳过 CAN `byte[5] bit 2`（VCSEC 蓝牙测距），强制 `VAPI_deviceInSummonRange = true`（`libQtCarVAPI.so.1.0.0 @ 0x00ce68f3`）。
- **3.2 国行坐标偏移修正（`5.0m` 双入口方向偏移）**
  - 跳过 `CarAPIUtils::getEstimatedWGSLoc()` 二次火星坐标偏移（`QtCarServer @ 0x009a29cb`）。
  - 通过共享纯寄存器子函数 `tl_offset10m`（纯 `.text` `0xcc` padding 接力，零改 ELF header / 文件大小），同时覆盖 `RemoteSummon::deviceLocationUpdated` 与 `RemoteSummon::command` 双入口：按手机相对车机方向将下发给 AP 的手机坐标钳制在车机周围 **`5.0m`**（`accuracy=3.0m`），`CAPI_summonGoalLocation` 保持原厂以便正常指定目标点。
- **3.3 Wi-Fi 与远程哨兵/摄像头解锁**
  - `webrtc-comms` 跳过只认蜂窝网卡限制（`0x008ed180`），放行纯 Wi-Fi 召唤视频流（iptables `WEBCAM` 规则调整）。
  - `QtCarServer` 解锁 `hasWebcamLocale` 与 `hasMobileDashcamViewer`。
  - `libQtCarGUI.so.1.0.0` 合入 Wi-Fi / SAP 共存补丁（`0x02ad17a2`）。
- **3.4 座椅 UI 与稳定性补丁**
  - `ForceSeatUI_GUI`（35 sites）/ `ForceSeatUI_VAPI`（3 sites）与 `SeatKeepPanel1/2`。
  - `libQtCarUtils.so.1.0.0` `ConfigNoRestart`（`0x47cfa7`）防止配置变更触发自动重启 `QtCar`。

### 4. `LD_PRELOAD` 热开关与视觉增强
- **4.1 `libteslahook.so` 符号劫持库**（`src/hook/libteslahook.c`，33 个导出符号，免重启热开关）
  - 地区解锁与基础特性独立开关。
  - **挡内应用 / 剧场全屏**（`fullscreen_in_gear`，1 符号，默认关闭）。
  - **FSD 驻车启动与完整能力放开**（`fsd_full`，9 符号，默认关闭）。
  - **全量摄像头能力放开**（`camera_full`，10 符号，默认关闭）。
- **4.2 SR 视觉增强独立开关**（`deploy/scripts/patch_sr_enhance.sh`）
  - 独立零 Python 脚本，双 SHA-256 校验、P 挡保护、`XPIN=1` 维持，在控制台「SO 与 Preload」页面单独启停。

### 5. 工程工具箱（`deploy/scripts/toolbox_ops.sh` · `/api/toolbox`）
- **5.1 OTA 三层拦截与管理**
  - 防火墙层拦截固件更新与 `gadget-updater` 地图更新；
  - 服务层非刷写态停用更新器并可准确还原；
  - 驻车 P 档安全清包（一键删除已下载未安装的固件/地图 OTA 包）；
  - 主动触发最新更新检查（`zen-updater` 握手刷新）。
- **5.2 工程 / 服务 / 工厂模式统一开关**
  - 封装 `GUI_developerMode`、`GUI_serviceMode`、`GUI_serviceModePlus`、`GUI_factoryMode`、`GUI_factoryModeLimitOverride`、Debug Tools 菜单、DAS 智驾视觉层、Chromium 日志开关。
  - 支持开机自启动维持（`reconcile`）与一键安全退出恢复原厂态。
- **5.3 全域 DataValue 探针与双通道读写**
  - 解除 `GUI_*` 白名单限制，支持搜索/盯盘收藏/读写 `FEATURE_*`、`VAPI_*`、`BMS_*`、`HVAC_*`、`DAS_*`、`MEDIA_*` 等任意信号（同步走 `sdv` 与按前缀路由的 `set-local-dv`）。
- **5.4 副驾行车娱乐 / 播放模式**
  - 独立 6 键 DataValue 开关，免改二进制切换。
- **5.5 原生 D-Bus 弹窗与全屏截屏**
  - 兼容 2025/2026 固件 2 参/3 参签名的原车左下角原生 Toast 弹窗。
  - 工具箱内置全屏截屏与预览保存，方便排查 UI/Bug。

### 6. CarPlay 深度定制（`deploy/allplay/`）
- **6.1 布局与分辨率**
  - 底部 Dock 布局（`viewAreaStatusBarEdge=1`），左右满屏 `1188×1000` / 上下分屏切换，自定义 Display DPI（80–180，默认 `132`）。
- **6.2 隐藏工具栏与原生车标入口**
  - 支持隐藏全屏/设置按钮，保留右侧空白隐形设置入口与左侧全屏/收起操作，App 列表提供原生 Tesla 车标进设置页。
- **6.3 媒体兼容与 Wi-Fi 信道观测**
  - 修复与原生音乐播放互斥、音质角标残留与 iAP2 封面/元数据传输；控制台实时展示原厂报告的 Wi-Fi 与热点信道（`[wifi-channels]`）。

### 7. Apple Music 无损音频与原生 UI（`deploy/am-lossless/`、`patch_am_native.sh`）
- **7.1 无损音频桥接与 WASM 解码**（`am-lossless-bridge.mjs`）
  - FLAC / EC3 解码与播放桥接、离线下载队列管理、USB 曲库支持。
- **7.2 原生 UI 注入**
  - 双语逐字歌词（`yrc`）、音质徽章、顶栏导航补丁与播放停止守卫。

### 8. AI 语音代理（`gemini-proxy/` · Grok / Gemini）
- **8.1 语音控车与导航**
  - 兼容多模型配置（`thinkingConfig` 前缀匹配），支持自然语言车控与「下个路口 / 第 N 个路口转向」等动态路口指令。
- **8.2 双唤醒协调与字幕诊断**（`3.4.4`+）
  - 拆分唤醒会话（`10s`）与麦克风会话（`90s`）超时；owner-scoped 播放保护防止旧轮次误清。
  - `vehicle()` 前置检测通话/休眠状态与 PipeWire 麦占用；`pw-record` `6s` 看门狗与阶梯重连退避（`3/5/10/20/30/60s`）。
  - 原生字幕时序与 `caption_offset_ms`（`±500ms` 钳位）及运行诊断指标（`first_ms`、`cue_late_ms`、`rss_kb`、`fds` 等）。
  - *已知问题：`Hey Grok` 离线唤醒加载 `libSnsrJNI.so` 时缺 `snd_pcm_hw_params_any` 符号（主语音 `gemini-4-live` 正常）。*

### 9. AMD 硬件 H.264 WebRTC 远程控屏（`remote-screen-rtc/`）
- 纯 Go + `pion/webrtc/v4`，通过 `vaapipostproc` + `vaapih264enc` 硬件编码推流，DataChannel 回注 `/dev/input/event2` 触摸。
- 3 档画质（`fast 1280×800` / `balanced 1440×900` / `native 1920×1200` @ 30fps），支持 cgroup 内存封顶、OOM 保护、残余内存熔断与断开即停。

### 10. 行车记录仪、抓包与网络工具
- **10.1 行车记录仪时长解锁**（`patch_dashcam_limit.sh`）：解除默认 24 小时循环录制限制。
- **10.2 抓包与诊断**（`cap_run.sh`）：内置抓包启动与管理。
- **10.3 Tailscale 与内置 SSH（按需下载）**（`tailscale-kit/`）
  - userspace 模式 `tailscaled` + SOCKS5/HTTP 代理 + 独立 `sshd`（默认 `2222` 端口），二维码登录与节点状态面板。
  - 未安装二进制时在 TeslaLab 控制台点击「下载安装 Tailscale」自动拉取 `tailscale-kit-amd64-1.106.6.tar.gz`、校验 SHA-256、记账注册 XPin 并自动启动。

---

## 3.5.0 发布包

| 文件 | 用途 |
| --- | --- |
| `root-cockpit-deploy-3.5.0.tar.gz` | 轻量版，保留旧版一键安装脚本使用的 deploy 命名。包含 Tailscale 管理脚本和校验清单 |
| `root-cockpit-full-3.5.0.tar.gz` | 完整版，额外包含两个 Tailscale 程序 |
| `root-cockpit-tailscale-kit-3.5.0.tar.gz` | 用于给已装 3.5.0 轻量版的车机离线补装组件 |
| `PACKAGES.sha256` | 三个压缩包的 SHA256 |

主程序选轻量版或完整版之一。轻量版可通过控制台在线下载组件。离线补装时，将独立包放到有足够剩余空间的持久存储，并使用 3.5.0 已安装的管理脚本。不要把组件包直接解压覆盖主程序的发布清单。

```sh
sh /home/tesla/tailscale-kit/bin/install-kit.sh --offline /home/tesla/root-cockpit-tailscale-kit-3.5.0.tar.gz
```

补装会启动服务。首次登录需授权，SSH 仅在已配置公钥时启动。状态、密钥和已有配置保留。网络下载源继续复用固定版本 1.106.6，在线与离线使用同一份程序哈希清单。

## 构建与发布

使用 Python 3.13、Node.js 22、Chrome、可通过 Node 加载的 Playwright 和支持竞态检测的 Go 1.24。项目内所有版本号以 `VERSION` 为准。前端维护 `src/ui/index.html`，标有 BEGIN / END 的生成区段维护对应的 `src/components/` 源文件。

- `./release.sh` 在临时目录生成版本快照，执行回归和归档校验，全部通过后输出到 `dist/`。
- `./release.sh --sync` 在上述检查成功后还会同步部署快照，供发布提交使用。发布前检查变更，提交并推送主分支与对应的 v 版本标签。
- `python3 publish.py` 离线核对清单、权限和三包哈希。
- `python3 publish.py --publish` 检查本地和远端标签，上传至 GitHub 草稿，核对四个附件的服务端摘要后公开发布。支持 GH_TOKEN 或 Git 已保存的凭据。上传中断后可重跑，已有公开版本不会被覆盖。

## 目录结构

- `src/hook/` — `libteslahook.c` 及构建脚本 `build_teslahook.py`（33 个导出符号）
- `src/ui/index.html` — 控制台前端源码（同步至 `deploy/index.html`）
- `src/components/` — 模块化组件源码（语音生命周期、首页、CarPlay 等）
- `remote-screen-rtc/` — AMD 硬件 H.264 30fps WebRTC 远程控屏服务端源码
- `gemini-proxy/` — Grok + Gemini AI 语音代理源码（Go）
- `deploy/` — 车机部署树（`root-cockpit.mjs`、`cockpit-supervisor.sh`、`install-cockpit.sh`、`tl-service`、`scripts/`、`allplay/`、`am-lossless/`、`tailscale-kit/`、`gemini-proxy/`、`bin/`、`lib/`）

## 单项维护命令

```sh
cd /home/tesla/root-cockpit
sh tl-service status console
sh tl-service reload music
sh tl-service upgrade gemini /absolute/path/to/new/deploy
```

（重载与升级要求驻车 P 挡，更新前自动备份至 `/home/tesla/tl-backup-组件名-时间-PID`，失败自动尝试回滚。）

## 更新日志

详见 [CHANGELOG.md](./CHANGELOG.md)。
