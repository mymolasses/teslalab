# 更新日志 (Changelog)

## 3.7.1

- **国区双唤醒词共存（「嘿特斯拉」→ 原生语音 + 「Hey Grok」→ Grok/Gemini）**：
  - 新增 `gemini-proxy/libwaketap.c` 与 `build_waketap.py`，编译 `deploy/gemini-proxy/libwaketap.so` 通过 `/usr/lib/libnssckbi-testlib.so` bind-mount + Minijail 末尾 `-b` 注入 `/usr/bin/wake-word`，从被独占的物理多麦阵列 `/dev/snd/pcmC1D1c`（48kHz 16ch S32_LE）无锁分流降采样至 16kHz S16_LE 写入 `/tmp/wake-word/waketap.ring`，`gemini-proxy` 直接读取环形缓冲实现息屏/待机状态下的本地「Hey Grok」唤醒，同时完全不影响「嘿特斯拉」原生唤醒。
- **修复语音「启动 FSD」误报成功但实际未启动**：
  - 新增 `gemini-proxy/start_fsd.go`，避开量产固件中已禁用（`Start FSD from park is only available in development builds`）的 `navStartFSD` 接口，改为先检查 `DAS_autopilotState`、`GUI_startFsdButtonState` 与 `GUI_startFsdButtonUnavailableReason`（不可启动时直接返回中文原因），满足条件时通过 `GUI_startFsdButtonPressed` 触发并轮询确认进入 `ActiveFsd` 后自动复位，彻底杜绝未启动却口头播报已启动的问题。
- **Gemini Live 车内防误打断调优（方案 A）与左下角字幕修复**：
  - `realtimeInputConfig.automaticActivityDetection` 默认调整为 `startOfSpeechSensitivity: START_SENSITIVITY_LOW`、`prefixPaddingMs: 250`、`silenceDurationMs: 400`、`endOfSpeechSensitivity: END_SENSITIVITY_HIGH`，并支持在 `config.json` 通过 `vad_*` 字段自定义覆写（含 `vad_activity_handling: "NO_INTERRUPTION"`），大幅减少车内咳嗽/路噪或换气停顿导致的回复被打断。
  - 修复 `gemini-4-live` 等模型未返回 `outputTranscription` 时左下角不显示回复字幕的问题，补齐非 `thought` 文本兜底与结束强制刷新。
- **沉淀车机开发与 XPin 安全规范**：新增 `docs/DEVELOPMENT_GUARDRAILS.md`，固化 XPin 红线（严禁读写 `exceptions`、统一 `xpin_register.sh` 合并注册、禁止 `XPIN=1` 硬阻断）、Minijail+AppArmor 注入与 FSD/控车状态回读规范。

## 3.7.0

- **全面修复 XPin 兼容与重启自恢复**：
  - 恢复安全版 `deploy/scripts/xpin_register.sh`（`flock` 互斥、通过 `/sys/kernel/security/xpin/control` ioctl 注册、本地 `/run/.xpin_registered` 记账、自动保留外部 `/run/xpin_libs.list` 与可选 `/home/tesla/xpin_preserve.list`，绝不读写 `/sys/kernel/security/xpin/exceptions`）。
  - 移除 6 个核心补丁脚本在 `XPIN=1` 下的硬拦截并补回安全注册调用：`patch_am_native.sh`（无损音频）、`install_teslahook.sh`（LD_PRELOAD）、`patch_region_unlock.sh`（SO 区域解锁）、`patch_sr_enhance.sh`（SR 增强）、`patch_grok_doubao.sh`（Grok / 豆包切换）、`patch_dashcam_limit.sh`（行车记录仪时长）。
  - 补齐 `cockpit-supervisor.sh`（`gemini-proxy` / `libunbuf.so` 与 `xpin_register.sh` 开机同步）、`install-cockpit.sh`（保留第三方自定义 `/home/tesla/xpin_register.sh`）、`tailscale-kit/bin/stage-bins.sh`（重启后 Tailscale 自动注册）、`start_remote_screen.sh`（远程控屏二进制注册）与 `start_allplay.sh`（CarPlay 二进制与集成库注册），确保车机重启后所有模块在 `XPIN=1` 下开箱即用。

## 3.6.8

- **APE 同步服务状态透出至卡片**：首页「FSD 与 APE」卡片（卡片摘要与展开详情）及 FSD 专题页顶部「APE 生效等级」卡片均直接展示 APE 同步状态与 `service-shell`、`odin-engine` 运行状态，无需再下翻核对。

## 3.6.7

- **修复 Spotify 离线无损频繁超时退回原声**：`deploy/am-lossless/webapp/apple-lossless-ui.js` 将 Spotify 离线音轨对齐截止时间由 `1500ms` 放宽至 `6500ms`、`tryPlayUrlFast` 加载超时由 `1500ms` 放宽至 `4500ms`，适配车机 Spotify 切歌时 1.5–4 秒的 HLS + Widevine DRM 加载耗时，实车验证已正常切至 FLAC。

## 3.6.6

- **修复新车首次启用 Apple Music 无损导致原厂音乐 App 不可用（Issue #3）**：
  - `deploy/scripts/patch_am_native.sh` 新增原厂媒体网页基底自动初始化：当 `/home/tesla/media-webapp` 缺少原厂核心 HTML 入口时，先自动从 `/opt/media-webapp` 完整复制基底（若已被残缺目录覆盖挂载则先安全卸载再复制），并验证完整性后再注入前端脚本。
  - `deploy/am-lossless/bridge/start-am-lossless.sh` 在 `mount --bind /home/tesla/media-webapp /opt/media-webapp` 前增加完整性门禁，缺少核心 HTML 入口时拒绝挂载并报错退出，彻底杜绝遮挡原厂 QQ 音乐 / 网易云 / Apple Music 页面。
  - `patch_am_native.sh --restore` 补齐停止音乐桥、卸载 `/opt/media-webapp` 覆盖挂载，并在 `--restart` 时清理 `/home/chromium-app/.cache/*`，避免错误首页的 HTTP 304 缓存残留。
- **新机 Spotify 首页 `country=CN → US` 自动生效**：
  - `patch_am_native.sh` 与 `update-media-ui.sh` 的 HTML 注入列表扩展至全部 `spotify/*.html` 入口页（含 `spotify/home.html`、`spotify/browse.html`、`spotify/library.html`、`spotify/login.html` 等），确保新车直接进入 Spotify 首页即可自动加载 `apple-lossless-ui.js` 的 `country=CN → US` 与 `market=CN → from_token` 重写。

## 3.6.5

- 离线升级脚本 `deploy/admin-upgrade.sh` 加固：升级成功后自动清理历史备份目录 `$session/prior` 与过期锁目录 `offline-stale.$$`，避免长期堆积；`safe_path()` / `put()` 支持跨版本新增子目录文件并保持逐级真实路径校验。
- 修复 `/api/status` 首次请求或间隔超过 10 秒时 `module_versions.gemini_proxy` 回退显示 `—` 的问题：保留非阻塞探活语义，在采集命令完成后读取最新探活结果。

## 3.6.4

- 移除车机整包升级按钮、在线下载接口和状态轮询。新增独立的管理员离线升级和中断恢复入口，保留原有网络服务。详见[升级与恢复](./docs/UPGRADE_RECOVERY_CN.md)。

- 首页常用功能首位新增蓝色「FSD 与 APE」卡片，「车辆与功能」新增工程工具箱快捷入口。详情页将主备等级、FSD 下发状态与各自的同步、拦截入口分列展示。根据 4 项关键配置显示已下发、部分下发或未下发，回读缺失时提示待核实，修正顶部 FSD 开关取值。
- 全部下发选项与 3.6.1 的导航调整对齐。显示当前拦截配置与七项导航调整是否一致，保留用户已有配置。
- 延续 3.6.3-fix 的升级锁检查、运行目录脚本补齐、无损音频切换和卡片宽度预览调整。
- 增补第三方项目冲突排查与 FSD/EAP 权益说明。

## 3.6.3

正式发布版本（汇总 `v3.6.3-rc1` / `v3.6.3-rc2` 并完成代码审查加固）：

- **升级与恢复加固**：
  - `deploy/cockpit-supervisor.sh` 的 `upgrade_lock_active()` 同步检查 `pid` 与 `worker.pid`，与控制台 `lockActive()` 和恢复锁逻辑保持一致，避免父进程意外退出时误判锁失效。
  - `deploy/package-transaction.mjs` 的 `committed` 恢复分支在清理备份前校验 `base/release.json` 存在且 `build` 与 `journal.newBuild` 一致，防止异常中断后误删备份。
  - `deploy/tailscale-kit/bin/install-kit.sh` 等待 `tailscaled.sock` 改为兼容 BusyBox 的整数 `sleep 1`（最多 10s）。
- **XPin 多工具共存**：安装与 Gemini 启动不再自动修改 XPin，保留第三方助手、状态及临时文件；需要替换原厂组件的可选补丁在检测到 XPin 时拒绝盲改。
- **独立网络服务模板**：提供默认停用的 `teslalab-tailscale` 与 `teslalab-sshd` runit 模板，识别外部 PID 并保留现有连接。
- **300 车机适配文档**：新增 [docs/PORTING_300_OFFSETS.md](./docs/PORTING_300_OFFSETS.md)，汇总 200.11 基线所有 `.so` / 二进制偏移与 `LD_PRELOAD` 符号清单，并附 300 车机 AI 自动定位适配提示词。

## 3.6.3-rc2

- 升级切换前写入持久事务日志。升级子进程被终止后，由协调进程恢复旧目录和运行文件。整机断电或两个进程同时终止时可从本地候选包运行恢复入口。
- 迁移包内自定义 FC 时以持久配置优先，其次采用迁移后的本地覆盖值。既有备份保存在未占用的文件名下。
- 从旧 supervisor 接入时，按原发行包哈希核对旧助手。只替换归属可确认的 TeslaLab 助手，不停现有 Tailscale/SSH，也不改第三方 XPin 脚本。遇到未知助手时停止切换。
- 保留独立 Tailscale/SSH 模板。模板默认停用，目标固件的注册、冷启动和休眠恢复尚未实车验证。

## 3.6.3-rc1

本地候选版，基于 v3.6.2。用于审核与模拟验证。

- 增加车机端升级入口。首次接入沿用当前 supervisor，只重载 Web 控制台。新版健康检查失败时回退，成功后保留上一版本供手动回退。
- 移除新版安装与启动路径中的 XPin 自动注册，保留现有第三方助手、注册状态和临时文件。需要替换原厂组件的可选补丁在检测到 XPin 后停止。
- 为 Tailscale 和套件 SSH 分别提供 runit 服务模板。安装只暂存模板，默认停用。显式注册后由服务管理器托管，控制台识别第三方和旧实例并保留现有连接。
- Tailscale 暂存、离线组件安装和控屏更新增加执行验证与失败回退。

本候选版仍待验证目标车机上的独立服务注册、冷启动和休眠恢复。升级进程被强制终止后的恢复、旧 supervisor 的迁移，以及自定义 FC 旁路备份冲突仍是公开待办。普通健康检查失败的回退和手动回退均有本地模拟覆盖。

## 3.6.2

- **XPin 多工具共存与安装冲突修复**：
  - 安装主流程与 Gemini 启动不再自动修改 XPin 状态（合入 `80357e1` 并首次随正式安装包发布），保留车机已有的 `/home/tesla/xpin_register.sh`。
  - 统一 XPin 注册入口：清理 `install_teslahook.sh`、`patch_am_native.sh`、`patch_dashcam_limit.sh`、`patch_region_unlock.sh`、`patch_sr_enhance.sh` 内的内联注册重复代码；全部模块（含 `patch_grok_doubao.sh`、`start_allplay.sh`、`start_remote_screen.sh`）改为优先调用 `/home/tesla/xpin_register.sh`，其次 `/run/cockpit/scripts/xpin_register.sh`。
  - `deploy/scripts/xpin_register.sh` 锁内备份并恢复已有 `/run/xpin_libs.list`，避免覆盖第三方工具的临时列表；新增可选保留清单 `/home/tesla/xpin_preserve.list`（每行一个绝对路径，`#` 开头注释），提交新白名单时自动合并保留第三方路径。
  - 全程不读取 `/sys/kernel/security/xpin/exceptions`，仅在有新增未注册文件时于 `flock` 互斥锁内临时切换并按原值恢复 `enforce`。

## 3.6.1

### 实车故障与影响

- 长途导航算路期间，QtCar 匿名内存曾在约 34 秒内增加约 840 MiB，触及进程内存组的 1500 MiB 上限后被系统终止，导致中控界面重启。
- 另一次故障中，百度车道级导航服务 LaneNav 无响应，3D 地图严重卡顿。LaneNav 随后触及 1 GiB 内存与交换空间上限，被系统终止并自动拉起。QtCar 在这次故障中持续运行。
- 本次调整针对上述长途导航场景的稳定性风险。高速车速、单个配置开关与故障之间的因果关系仍待验证，两次故障是否同源也有待确认。

### 配置调整

- **FSD / 导航 Feature 配置优化（对齐原厂）**：
  - `disable_recalc_alt_plans_in_eta_update` 恢复为 `true`（禁止 ETA 刷新时连带重算备选行程计划，降低长途算路内存暴冲风险）。
  - `disable_charging_site_maps` 恢复为 `true`（与原厂一致，关闭充电场站内部地图）。
  - 移除 `force_valhalla_speed_limits`（同步移除手动下发 `FEATURE_forceValhallaSpeedLimits`）。
  - 补回原厂 4 项定位/航位推算/成本缓存开关：`enable_localizer_use_cached_cost`、`enable_localizer_use_cached_cost_when_nav`、`enable_online_localizer`、`enable_dead_reckoning_localize_improvement`（均为 `true`）。
- 同步更新 `deploy/fc_payload.json`（4567 拦截下发 / 内嵌 `FC_PAYLOAD_B64`）与 `deploy/scripts/apply_feature_norestart.sh`（手动下发 `GUI_featureConfig` blob 及 D-Bus `FEATURE_*`）。

## 3.6.0

本次正式版汇总 beta.1 至 beta.7 的最终实现，适配 AMD MCU3 / 2026.26.200.11。原生 CarPlay 组件基于该固件重新构建，保留原车 CarPlay 图标与入口。

### CarPlay 与蓝牙

- 支持 USB 有线及无线 CarPlay，有线优先可关闭。移植 NCM/lwIP、iAP2 认证与视频会话逻辑，保留原有无线连接。
- 优化首个 RTSP 请求接收，手机报告有线不可用时等待状态更新。首次会话启动超时自动重建一次 USB 会话并切换本地 IPv6 地址，增加网络握手诊断。
- 修复拔线时接收器重复关闭的竞态，统一清理监听端口和连接资源，避免接收器崩溃及窗口闪烁。
- 全屏车速与 AP 状态显示支持即时开关，增加 D-Bus 错误保护。驾驶信息以原车仪表为准。
- 蓝牙控制器支持自动、强制前排、强制后排。指定控制器不可用时可切回自动，保存后重启 CarPlay。HFP 通话麦克风自动切换默认关闭，多台符合条件的手机接入时跳过切换。
- 保留底部 Dock、左右及上下分屏，DPI 支持 70–180（默认 132），新增快捷档位及接收端参数显示。最终布局由 iPhone 决定。

### 音频、媒体与界面

- 左侧原车媒体卡片可选，优化 iAP2 封面和音乐信息同步及媒体焦点，避免抢占原车蓝牙媒体逻辑。
- 恢复 Apple Music / Spotify 左下角原生音质标志，切换音源时刷新徽章并清除旧歌词。保留音频解除静音、歌词缓存和媒体安装脚本修复。
- 控制台提示和确认弹窗统一车机风格，保留取消、双重确认和错误提示。
- 安装时保留运行中的 tailscaled，降低远程升级中断连接的概率。

### FSD / APE

- 首页及 FSD 页面明确区分本地配置、主备实际生效等级、官方权益和云端配置获取。
- 手动刷新前提示等级变化风险。当前 self-driving 时明确提示可能变成 enhanced，当前 enhanced 时询问是否完成 9.9 相关操作。
- 刷新后显示主备实际等级并提示变化及下一步建议，包括 enhanced 恢复为 self-driving 的结果。缺失状态不使用永久配置代替。
- 获取云端配置保留双重确认，避免误触。

### 安装包与验证

- 轻量版、完整版及 Tailscale 独立包均提供 SHA256 校验清单。
- beta.7 已在目标固件实车验证有线 CarPlay 恢复视频显示及原生音质标志恢复。蓝牙三档配置、DPI、安装和控制台通过本地回归。前排蓝牙仍取决于原车控制器可用状态，其他手机和固件组合需自行验证。
- 感谢 taylorosie13/allplay-tesla 的有线 CarPlay、HUD 与媒体集成改动。原生构建来源见 allplay-provenance.json。

## 3.6.0-beta.7

- 有线 CarPlay 更早接收首个 RTSP 请求。手机报告有线不可用时等待状态更新。首次连接超时后重建一次 USB 会话并切换本地 IPv6 地址，记录 NCM 收发和连接统计。
- 拔线时由会话线程统一关闭接收器，清理旧连接和监听端口。
- 增加蓝牙控制器自动、强制前排和强制后排选项，保留原车蓝牙保护逻辑。
- 显示密度支持 70–180 DPI，增加快捷档位、接收端参数及握手日志。

## 3.6.0-beta.6

- 首页和 FSD 页手动刷新前提示等级变化风险，enhanced 时补充可选套餐说明。读取后展示主备生效等级与下一步建议。
- 区分只读刷新和获取云端配置，保留云端更新双重确认。缺少生效等级时不再用永久配置代替。
- 本地配置、主备生效等级和官方权益分别说明。

## 3.6.0-beta.5

- 保留 beta.4 的音频静音释放、歌词缓存及安装脚本调整。
- AllPlay 不再反复改写原车音质徽章的可见性。启用媒体卡片时停用原有蓝牙抢占逻辑，关闭时不启动桥接线程。
- 控制台确认操作统一为车机风格弹窗，保留双重确认及取消保护。

## 3.6.0-beta.3

- 面向 AMD 2026.26.200.11，沿用 3.5.2 的 CarPlay 启动器、图标、分屏布局与 DPI 设置。
- 新增有线 CarPlay、全屏车速和 AP 提示、左侧媒体卡片。车速显示可即时切换，其他选项在启动 CarPlay 时读取。
- 蓝牙 HFP 自动切换默认关闭。多台符合条件的 iPhone 同时连接时跳过切换。
- 此版本尚未实车验证。请在驻车状态测试，以原车仪表为准。


## 3.5.2

- 隐私与凭据脱敏：清空公开代码中 `apple-lossless-ui.js` 与 `am-lossless-bridge.mjs` 预填的 `wrapperToken` 默认值，并移除私有域名节点预设，改由用户自行配置或通过环境变量/私有部署脚本注入。

## 3.5.1

- 修复 Hey Grok 唤醒器加载失败：在加载 `/usr/lib/libSnsrJNI.so` 前先以 `RTLD_GLOBAL` 预加载 `/usr/lib/libasound.so.2`，解决 `undefined symbol: snd_pcm_hw_params_any`。
- 完善工程工具箱「一键删除固件包」完整方案：清理前先停止 `zen-updater`/`updater`，清空暂存目录与任务缓存，删除非当前运行版本的 `release_notes_*_staged*` 和 `owners_manual_*_*.json`，完整重置全部 7 个 `GUI_softwareUpdate*` 状态键，并在严格校验活动根分区后移除 `offline-package` 映射、清零非活动槽位头部 16 MB；`ota_block` 开启时同步阻断 `lo:4567 --uid-owner updater`。
- 统一 TeslaLab 全站提示为工程工具箱原生 D-Bus 弹窗方案（`com.tesla.CenterDisplayDbus.displayMessage`，自动兼容 2/3 参签名 + 1.5s 同文案节流），网页端 toast 样式对齐原厂 `am-native-toast`（底部居中、浅/深色自适应、语义色指示点）。
- 修复 Apple Music 无损切歌时偶发持续无声的问题：`rememberMedia()` 忽略 `<= 0.01` 的淡出音量，`setMusicKitMuted(false)` 兜底遍历并解除所有匹配 `<audio>` 节点的静音，且 `foreignMuteTimer` 仅在明确处于无损源时执行压静音。

## 3.5.0

- 修复控制台仍返回旧内嵌首页的问题。独立页面、HTTP 实际响应、版本和构建编号在发布时交叉校验。
- 修复两个新增接口的请求体解析，服务状态未知时禁用操作。操作后复查目标状态，失败不再显示成功。
- 轻量版首次安装即部署 Tailscale 管理脚本。在线下载加入任务互斥、进度、磁盘检查、哈希验证和服务就绪检查，支持离线补装。
- 同步 Gemini 守护组件和部署快照，保留媒体、CarPlay、Wi-Fi、双主题与独立服务升级流程。
- 分别生成轻量版（deploy）、完整版（full）与独立组件（tailscale-kit）的文件清单和统一的 PACKAGES.sha256。
- 发布前执行隔离构建、三包校验、浏览器和模拟服务测试。未做本版本实车路测。

## 3.4.9

- FSD 与 APE 页面「APE / APEB 智驾授权状态」卡片新增「屏蔽 FSD/APE 同步」开关按钮与实时状态徽章（未屏蔽 / 部分屏蔽 / 同步已屏蔽）。
- 新增 `GET /api/fsd/ape/sync` 与 `POST /api/fsd/ape/sync`（`action: block | unblock`），通过 `sv stop/start service-shell` 与 `sv stop/start odin-engine` 控制同步并回显两个服务的实时状态。

## 3.4.8

- **轻量化拆包**：主发布包 `root-cockpit-deploy-3.4.8.tar.gz` 不再包含 `tailscale` / `tailscaled` 二进制（保留 `tailscale-kit/bin/*.sh` 管理脚本），体积由 `50M` 大幅缩减。
- **Tailscale 按需下载部署**：新增 `POST /api/tailscale/install`，当车机未安装 `tailscaled` 时在 TeslaLab 页面显示「下载安装 Tailscale」按钮，点击后自动下载固定组件包 `tailscale-kit-amd64-1.106.6.tar.gz`、校验 SHA-256、记账注册 XPin（零读 `xpin/exceptions`）并自动启动 `tailscaled` + `sshd2222`；已安装则照常保留并自动启动。
- 修复 `install-cockpit.sh` 中 `pkill -9 -f` 误杀包含该参数字符串的 SSH 会话问题（改为 `[c]ockpit-supervisor.sh` 字符类匹配）。

## 3.4.7

- **紧急修复 Kernel Panic**：彻底移除 `xpin_register.sh`、`cockpit-supervisor.sh`、`patch_region_unlock.sh`、`patch_am_native.sh`、`patch_dashcam_limit.sh`、`patch_sr_enhance.sh`、`install_teslahook.sh`、`patch_grok_doubao.sh` 中对 `/sys/kernel/security/xpin/exceptions` 的读取，避免触发 Tesla `5.4.302-INFOZ` 内核 `xpin_sb_collect_exceptions` / `dentry_path` 栈溢出 Panic。
- XPin 去重改为本地内存盘记账 `/run/.xpin_registered`（格式 `路径:inode`），生命周期与内核 XPin 完全一致：同文件跳过不抢锁不切 `XPIN=0`，文件被替换或重启后自动补注册并始终恢复 `XPIN=1`。
- `gemini-proxy` 重新以 `-X main.version=3.4.7` 交叉编译并同步 `release.json`。

## 3.4.6

- 召唤方向偏移由 `10.0m` 调整为 **`5.0m`**（`CAVE3` 常量 `b2cee7d8768c073f`），覆盖 `RemoteSummon::deviceLocationUpdated` 与 `RemoteSummon::command` 双入口，支持从 `10m` 版原地热升级。
- `xpin_register.sh` 增加无锁前置快检：已注册白名单的目标直接跳过忽略，未注册的才加锁补注册并恢复 `XPIN=1`。
- `install-cockpit.sh` 与 `cockpit-supervisor.sh` 启动前自动同步 `/run/gemini-proxy/gemini-proxy` 并按需幂等补注册 XPin，修复新二进制启动报 `Operation not permitted` 导致语音「服务待确认」的问题。
- 汇总 `3.4.4` 双唤醒/仲裁加固、`3.4.5` `captions.go` `±500ms` 钳位修正与 `main.version=3.4.6` 交叉编译产物。

## 3.4.5

- 基于 3.4.4 合并召唤方案二：`libQtCarVAPI.so.1.0.0 @ 0x00ce68f3` 恢复 `VAPI_deviceInSummonRange = true`（跳过 VCSEC 蓝牙测距），`QtCarServer @ 0x009a29cb` 跳过国行二次火星坐标偏移。
- `QtCarServer` `RemoteSummon::deviceLocationUpdated` 改为 5 段 `.text` padding 接力补丁（不动 ELF header/文件大小）：按手机相对车机的方向将下发给 AP 的手机坐标按车机坐标偏移 10.0m（`accuracy=3.0m`），`norm <= 1e-12` 或 NaN 时退化为车机坐标；`CAPI_summonGoalLocation` 保持原厂以便正常指定目标点。
- 修复 `gemini-proxy/captions.go:163` 读取 `CaptionOffset` 时未做 `±500ms` 钳位的小瑕疵。
- `patch_region_unlock.sh` 补丁总数更新为 `14/14`。

所有重要变更按版本记录于此。

---

## 3.4.4

- 修复构建时遗漏 Hey Grok 配置，增加双唤醒独立状态、通话及共享输入仲裁、休眠暂停和故障退避。
- 播放保护绑定当前轮次，增加语音诊断及字幕偏移。详见 VOICE-3.4.4.md。

## 3.4.3

- 语音代理按会话和轮次维护字幕，向原生卡片发送累计回答。打断时清空回答，并过滤同一消息内残留的音频和转录。
- 使用已写入的 24 kHz 单声道 PCM 估算字幕位置。实际播放时间受编码、网络与播放缓冲影响。
- 增加可选的 Hey Grok 离线检测，默认关闭。独立子进程读取共享语音输入并使用车机自带模型，原厂中文唤醒继续运行。
- 增加 3.4.2 发布清单作为校验基准。双唤醒和原厂卡片仍需实车验证。

## 3.4.2

- 修正 `deploy/scripts/patch_region_unlock.sh` 中 `libQtCarUtils.so.1.0.0` `ConfigNoRestart` 补丁的文件偏移为 `0x47cfa7`（十进制 `4706215`），实车已验证 `11/11` 全绿生效。

## 3.4.1

- 新增 3 个 `LD_PRELOAD` 独立热开关（`libteslahook.so` 升至 33 个导出符号，默认关闭）：挡内应用/剧场全屏、FSD 驻车启动与完整能力（9 符号）、GUI 侧全量摄像头能力放开（10 符号）。
- 召唤补丁对齐 `tesla-rootssh` 的 `summon` 组：移除旧的 4 处坐标偏移/测距补丁，保留 2 处 `1000.0f` 限值，新增 `libQtCarUtils.so.1.0.0` `0x47cf67` 配置变化不自动重启补丁（总计 11 项）。
- 新增 SR 显示增强（`lane-smooth-tesla`）零 Python 依赖独立开关 `deploy/scripts/patch_sr_enhance.sh`（15.6 KB，含 `libApVizGodot.so.1.0.0` 与 `ap_visualization.zip` 双 SHA-256 校验、XPin 白名单与 P 档安全锁），接入 `/api/sr_enhance` 与「SO 与 Preload」独立卡片。
- 修复 `install-cockpit.sh` 双写同步全部 11/12 个脚本至 `/home/tesla/` 与 `/run/cockpit/scripts/`，`root-cockpit.mjs` 为 `toolbox_ops.sh` 与 `patch_sr_enhance.sh` 增加多路径 fallback。

## 3.4.0

- 新增「工程工具箱」页面与 `deploy/scripts/toolbox_ops.sh`（`/api/toolbox` + `/api/toolbox/screenshot/`），整合 5 项高频运维能力。
- OTA 三层拦截与管理：UID 级防火墙拦截固件更新与可选 `gadget-updater` 地图更新、非刷写态服务层停用与恢复、联动同步 `hook_block_ota`；新增 P 档「请求最新更新」（清理 `zen-updater` 握手缓存并重连等待 `handshake-response`）及一键删除固件/地图/全部待装缓存。
- 工程/服务/工厂模式统一开关与自动维持：支持 `Service`/`Service Plus`、`GUI_developerMode`、`GUI_debugToolsMenu`、`GUI_dasDebugOn`、`GUI_chromiumDebugLogsEnabled`、`GUI_factoryMode`、`GUI_factoryModeLimitOverride`、`GUI_showroomMode`、`GUI_007Mode` 及一键恢复原厂安全态。
- 全域 DataValue 探针与双通道读写：解除白名单限制，支持关键词搜索、盯盘收藏、`sdv` + 按前缀路由 `set-local-dv` 双通道写入。
- 新增副驾行车娱乐/播放模式（6 键联动，关闭时非 P 档恢复音频限制）、原车左下角原生 D-Bus 弹窗（兼容 2/3 参签名）与一键全屏截屏预览。
- 合并 Wi-Fi/SAP 共存补丁入 `patch_region_unlock.sh`（14/14），`thinkingConfigForModel()` 改为前缀匹配并静默 `gemini-worker.sh` 竞态报错。

## 3.3.3

- 分离控制台、音乐桥和语音代理的保活逻辑，增加独立版本检查、单项重载、升级与失败恢复。
- 语音代理按配置接口版本检查兼容性。控制台单独重载不再重复初始化语音。
- 媒体页面在音源未知或切走时清除两个播放源的历史音质标，并丢弃迟到的消息。
- AllPlay 插件使用当前及已选媒体源交叉校验，只允许 Apple Music 和 Spotify 显示音质标。

## 3.3.2

- 后台仅回收页面缓存，设置持久化并显示保存失败。移除共享 Chromium 强制停止逻辑。
- 资源面板增加只读 Wi-Fi 诊断，按北京时间汇总有限日志样本，区分策略关闭、手动关闭记录和联网失败。
- AllPlay 界面组件来自 CI 52764194496，保护启动器回调，保持已关闭状态。其余组件沿用原基线。
- Gemini Live 规范模型名称，仅为已知型号配置思考参数。建立会话时若明确不支持，去除该参数重试一次，保持连续对话。

## 3.3.1

- 首页实时状态增加按需资源监控和后台内存设置。仅清理页面缓存，不再停止共享 Chromium。
- 投屏收到首个编码单元后切换，失败时尝试按原档位恢复。普通重连同步服务端档位。
- 统一 SSH 状态判断，补充回归测试。

## v3.3.0 (2026-12-30)

- 恢复 Chromium 后台回收，调整 SSH 进程判断和投屏重连按钮。

## 3.2.10

- 移除根据窗口残留记录强制停止共享 Chromium 的逻辑，由系统管理后台生命周期。
- 控屏优先采用服务端档位，在线改档通过活动接收页重新协商。握手失败时保留旧连接，旧版接收页需要先刷新。两端菜单从 Go 编码参数生成。
- Tailscale 自动任务在锁内尊重手动停止标记。轻量包继续携带管理脚本。合并重复的 SSH 状态检查。
- Wi-Fi 只读探测兼容两个 lv 路径，热点已启用且信道为 0 时查询备用来源。
- 点击版本号可查看构建标识。补充投屏、停止标记、页面选择框和信道回归测试。

---

## v3.2.9 (2026-12-30)

- **Tailscale 哨兵模式免疫保活**：`cockpit-supervisor.sh` 改为每 30 秒巡检 Tailscale / SSHD 存活状态，并以 `start-tailscaled.sh --foreground` 作为 `runsvdir-cockpit` 直接子进程运行（`PPID != 1`），免疫哨兵模式 `runmode_helper` 孤儿进程清理；`start-tailscaled.sh --stop` 写入 `manual_stop` 标记以尊重手动关闭。
- **TeslaLab 浏览器后台自动释放内存**：`cockpit-supervisor.sh` 监测 `WebApp.custom.cockpit` 退到后台 `paused` 满 30 秒后自动调用 `sv -w 10 force-stop chromium` 释放 `chromium-nointernet` 沙箱（约 350–385 MB 内存），严格限定仅作用于 TeslaLab，不影响 Apple Music / Spotify / 原生浏览器。
- **CarPlay 界面与交互优化**（同步自 `allplay-tesla-ci` Run `52697395575`）：
  - 未连接首页图标替换为 1254×1254 矢量渲染的等高等宽 CarPlay 图标；
  - 开启「隐藏全屏/设置按钮」后，左侧空白区（26% ±64px）同样保留点击切换全屏/收窄；
  - CarPlay 设置页改为顶部对齐，消除标题头上方多余空白并增加列表可视高度。
- **远程控屏细节修复**：`remote-screen-rtc` 前端恢复 `localStorage` 档位白名单补入 `relay`，刷新后正确记住省流中继档位。

## v3.2.8 (2026-12-30)

### 远程控屏修复与低码率中继档位
- **修复控制台「开/关远程控屏」与「切换画质」404 错误**：`src/ui/index.html` 中 `toggleVncScreen()` 与 `onVncProfileChange()` 请求路径修正为 `/api/service/action`，同时后端兼容 `/api/service` 路由。
- **新增远程控屏 `relay` 省流中继档位（`960×600 @ 15fps / 600 kbps`）**：专为 Tailscale 跨网 DERP 中继（弱网 / 对称 NAT 场景）设计，显著降低 SSH 隧道带宽占用（约 `75 KB/s`），避免高码率阻塞引发黑屏断流。

---

## v3.2.7 (2026-12-30)

### 实车联调根修 (P0)
- **修复 `/etc/car-assist.vars` 缩进导致 Gemini 语音重定向与状态核验失效**：实车 `/etc/car-assist.vars` 中的 `ENDPOINT=`、`CA_PATH=` 与 `ASS_TYPE=` 位于 `if/else` 块内带有 4–8 空格前导缩进；将 `applyProvider('gemini')` 的 `sed` 改为 `^[[:space:]]*ENDPOINT=` / `^[[:space:]]*CA_PATH=` 全分支替换，同步补齐入站 `-i lo -p udp --sport 18113` 规则，并修正 `VOICE_RUNTIME_CHECK` 严格核验 `127.0.0.1`（且不含残留 `assistant-api.`）与豆包补丁（`/usr/bin/car-assist` 挂载且不含 `ASS_TYPE="grok"`）。
- **修复实车 `lv` 路径与热点信道脱敏 (`<redacted>`)**：`wifi-value.sh` 与 `cockpit-supervisor.sh` 补齐车机真实路径 `/usr/local/bin/lv`；`wifi-channels.js` 在固件对 `LINK_sapChannel` 脱敏返回 `<redacted>` 时，只读回退 `timeout 1 /usr/bin/hostapd-bridge status` 读取真实 `channel=`（绝不修改任何无线配置），让无线 CarPlay 卡片实车正常显示热点信道与同/异信道状态。

---

## v3.2.6

基于 3.2.5 的 120dffd，使用独立分支构建。

- 启动时首次同步由 Go 代理比较完整配置，重载失败后即使控制台重启也能再次提交。相同配置沿用会话。首页与配置页复用语音运行状态逻辑，代理健康读取独立异步执行。
- Wi-Fi 采样使用单调时钟并扣除探测耗时，避免慢采样一直重置异信道计时。仍保留原厂信道决策。
- 远程投屏将候选连接与活动连接分离，收到应答并建立连接后交接，旧进程退出后才启动下一个编码器。新连接在交接前取消或超时不关闭现有会话。交接后硬件编码器启动失败仍需重新连接。
- Tailscale 启停和重启共用锁、进程归属判断和就绪轮询。控制台增加管理脚本版本及独立 SSHD 状态。轻量包包含管理脚本，安装时检查已有组件。完整包和轻量包共用安装入口。
- 区分 CarPlay DPI 文件缺失、空文件、恢复默认及非法值。备用音轨和暂停音轨停止续期，已发出的保护保留到五分钟期满。实际播放的交叉过渡音轨继续受保护。
- 清单记录权限，增量包含只修改权限的文件。新增 3.2.5 基线。历史基线权限来自对应的完整发布包。没有提供旧权限的自定义清单会保守地重新包含相应文件。
- 细节打磨：`proxyHealth()` 改用单调时钟 `performance.now()` 防止 NTP 校时回拨停摆；远程投屏前端安全解析纯文本错误并在切画质失败时保留提示不被帧率轮询秒盖；Tailscale 重启回退路径补齐 `stop-tailscaled.sh` 存在性检查；`manager.version` 同步权限保持 `0644`；CarPlay DPI 压平多行读取保持前后端校验一致。

## v3.2.5 (2026-12-30)

### 关键修复 (P0 / P1)
- **修复 Linux Go `Pdeathsig` 线程退出误杀远程投屏编码器**：`remote-screen-rtc` 的 `startEncoder()` 改为在独立 `runtime.LockOSThread()` 锁定线程中完整持有 `cmd.Start()` 至 `cmd.Wait()` 生命周期，消除 Go runtime 回收 M 线程时内核误向 `gst-launch-1.0` 发送 `SIGKILL` 导致的随机黑屏断流；`start_remote_screen.sh` 的 `stop_all()` 同时按本实例父 PID (`pgrep -P`) 兜底清理编码子进程，并改为先 `cmp -s` 跳过相同二进制与先 `chmod` 后 `mv` 原子替换。
- **补全语音运行态核验与前端实时刷新**：`runtimeVoice()` 判定豆包模式时同时校验 `/usr/bin/car-assist` 挂载，避免冷启动原厂 `ASS_TYPE="doubao"` 绕过二进制补丁恢复；`/api/status` 新增 `voice` 运行态与代理在线字段，消除前端总览徽章陈旧缓存，并在保存配置后即时刷新状态；`proxyNeedsReload` 初始值改为 `false` 消除重启后的无意义重载请求。
- **加固 Tailscale 启停生命周期与按需开机拉起**：`start-tailscaled.sh` 与 `stop-tailscaled.sh` 统一以 `/proc/$pid/exe` 校验进程归属；启动时在锁内等待最多 3 秒直至控制 socket 就绪（消除并发误报 `unhealthy`）；停止时 4 秒 `SIGTERM` 超时后二次校验归属并补发 `SIGKILL`，解决弱网重启失败；`cockpit-supervisor.sh` 在仅配置 `authorized_keys` 而未登录 Tailscale 时只拉起 `sshd`（不空耗 `tailscaled` 内存）。

### UI 文案统一与代码精简 (P2)
- **用户界面文案统一为 CarPlay**：无线 CarPlay 卡片中「跟随 AllPlay / AllPlay 偏好」全部统一为「跟随 CarPlay / CarPlay 偏好」，补齐 `键:值` 冒号格式使卡片字段排版对齐，并区分显式默认 `0` 与损坏 DPI 文件。
- **脚本去重与细节修复**：`wifi-value.sh` 补回 `\r` 剔除、`wifi-channels.js` 恢复 `12s` 采样周期；`start_allplay.sh` 的 `sync_dir` 对 `plugin` 目录同样 `cmp -s` 跳过无变更复制并仅在变更时触发 XPin 注册；精简 `patch_grok_doubao.sh` 重复内联 XPin base64 ELF 代码与 `tests/voice.cjs` 遗留无效分支。

---

## v3.2.4

- 基于 3.2.3 的 85dbe55。共用 Wi-Fi 字段读取与校验，无效值回退，单个可选字段缺失不会丢弃整组信道。保留原厂信道策略。
- 控制台按 AllPlay 设置界面统一为 80–180 DPI。原 181–240 记录在未重新保存前保留，启动时按 180 投影。未保存过控制台设置时跟随 AllPlay，保存后以控制台为准。恢复默认写入 0，启动时映射为 132。页面区分持久值与运行偏好，运行偏好不等于实测画面密度。
- 语音模式按实际服务核验，回退失败标为未知。Go 代理比较完整配置，相同配置重载不轮换连接，配置有变化仍应轮换。实际进程重启不能保留原对话。
- 投屏按本实例可执行文件判断归属，异常退出时由 Linux 回收编码子进程。合并 Tailscale 启动入口，跳过相同文件复制，增加组件锁及进程身份检查。控制台日志使用追加模式，超过阈值保留一份末尾备份。
- 删除未调用的 Dolby 探测函数，保留实际音频解码流程。构建时校验 AllPlay 原二进制摘要。allplay-provenance.json 中邻近仓库提交仅用于参考，未取得原始构建参数，未重新编译 AllPlay。
- 发布流程提供 lite、完整包、同版本 Tailscale 组件和可选的历史完整包增量。详见 README。

## v3.2.3 (2026-12-30)

### 关键回归修复
- **恢复 `CAR_ASSIST` 链 UDP 18113 放行规则**：在 `src/components/voice-lifecycle.js` 的 `applyProvider('gemini')` 中补回幂等 `iptables` 规则（`-o lo -p udp --dport/--sport 18113 -j ACCEPT`），彻底修复整车冷启动切入 Gemini 语音模式时 `car-assist` 被防火墙拦截导致无法直连 `gemini-proxy` 的问题，并在 `tests/voice.cjs` 中加入显式回归断言。
- **统一 CarPlay DPI 区间（80–240）与单一配置源同步**：将 TeslaLab 前后端与 `start_allplay.sh` 的 DPI 范围统一放宽至 `80–240`（默认值与输入兜底统一为 `132`），保存或重启 CarPlay 时同步更新 `/tmp/allplay-tesla/phone-state/display_dpi`，避免 TeslaLab 与 CarPlay 内部设置互相覆盖。

### Wi-Fi 兼容、CarPlay 启动加固与性能优化
- **扩展旧版 `hostapd-bridge` 卸载白名单**：`cockpit-supervisor.sh` 的 `wifi_migrate()` 现识别并安全卸载全部 3 个历史版本的 `/run/hostapd-bridge` 绑定挂载（覆盖 `3.0.0-rc4` / `3.1.0` / `3.1.1` / `3.2.0` 及旧 `start_allplay.sh`），同时在 `tests/wifi.py` 覆盖全量校验。
- **补充热点接口回退与信道探测提速**：`wifi_sample()` 在未命中 VLAN 22 时优先探测 `wlan1` 再回退 `ap0`；`src/components/wifi-channels.js` 优先使用 `/usr/bin/lv` 快速路径读取 `LINK_*` 数据并保留 `dbus-send` 兜底，降低后台高频 fork 开销。
- **延后 `allplay-rootd` QtCar 启动注入窗口（8s → 15s）**：重新编译 `deploy/allplay/bin/allplay-rootd`，将 `QtCar` 启动后的 `ptrace` 注入等待时间从 8 秒放宽至 15 秒，规避整车冷启动阶段与动态链接器 / Hook / D-Bus 初始化争抢导致的早期崩溃。

### 去重与代码清理
- **消除 XPin 注册与文件同步重复代码**：`cockpit-supervisor.sh` 的 `stage_voice_files()` 改为复用 `scripts/xpin_register.sh`（移除内联 base64 ELF 重复块）；`start_allplay.sh` 抽取 `sync_dir` 统一三段原子复制逻辑。
- **清理冗余与失效历史代码**：移除 `root-cockpit.mjs` 冗余方法判断、`start_remote_screen.sh` 废弃 VNC/WebCodecs 进程清理、`cockpit-supervisor.sh` 不存在的 `supervisor.log` 截断与周期性残留清理，以及不再参与构建的历史 `src/*.go` / `src/go.mod` 文件；同步更新 CarPlay 卡片描述并清理 README 中的非通用热点名。

---

## v3.2.2 (2026-12-30)

### Wi-Fi 信道观测与 CarPlay 冷启动协调
- **非侵入式信道观测 (`wifi-channels.js`)**：后台只读采样原厂 `LINK_wifiEnabled` / `wifiChannel` / `wifiFrequency` / `sapEnabled` / `sapChannel` / `sapRecoveryInProgress`，在无线 CarPlay 卡片实时展示 Wi-Fi 与热点信道状态及持续异信道（≥30s）提示，不写入任何无线配置或执行信道切换。
- **CarPlay 冷启动短暂等待 (`start_allplay.sh`)**：当 Wi-Fi 已开启、热点关闭且原厂 Wi-Fi 信道为 `0` 时，最多礼让等待 3 轮（每轮 1 秒）再拉起 CarPlay 服务，让原厂 STA 关联先稳定。

---

## v3.2.1 (2026-12-30)

### 退场 `hostapd-bridge` 拦截与本地链路观测
- **全面归还原厂信道决策权**：移除 TeslaLab 与 `start_allplay.sh` 对 `/usr/bin/hostapd-bridge` 的绑定拦截与网络重启逻辑；`cockpit-supervisor.sh` 启动时仅对已验证 SHA256 的旧版挂载执行一次安全卸载。
- **本地链路状态日志 (`wifi-events.log`)**：每 ~3 秒只读观测 STA/AP 网卡 `operstate`、`carrier` 与 AllPlay `wifi.resume` 窗口变化，记录于 `/run/cockpit/wifi-events.log`（64 KiB 自动轮转）供实车对比分析。

---

## v3.2.0 (2026-12-30)

### 服务生命周期统一、资源限流与完整自动化测试体系
- **组件化构建与全链路校验 (`build.py` / `verify.py` / `release.sh` / `delta.py`)**：抽取 `src/components/*.js` 核心模块（`dashboard`、`carplay-controls`、`voice-lifecycle`、`wifi-channels`、`download-queue`、`retention-client`），支持确定性构建、完整性清单 `release.json`、增量包验证、Go `-race` 竞态测试、Node/Python 单元测试及 Playwright 多分辨率双布局回归测试。
- **语音代理与远程控屏加固**：Supervisor 统一接管 `gemini-proxy` 进程并支持配置热重载与失败回退；修复 `remote-screen-rtc` 会话覆盖与异常帧缓冲增长问题；修复 `gemini-proxy` 预热与热备连接失效问题。
- **无损音乐桥接限流与清理调度**：旧下载接口增加并发与排队上限，离线缓存清理交由音乐桥统一调度。

---

## v3.1.1 (2026-12-30)

### Wi-Fi 稳定性根治
- **修复 `/run/hostapd-bridge` 交互式 `hostapd_cli` 管道提前 EOF 问题**：在 `cockpit-supervisor.sh` 与 `scripts/start_allplay.sh` 两处统一采用 `(printf '%s\n' "$*"; sleep 0.25; printf 'quit\n') | /usr/bin/socat -t1 -T1 - TCP:modem:38890`，确保 `hostapd-bridge status` 稳定返回 `state=ENABLED` 与当前 `freq`，彻底消除 `WifiLinkManager` 每 0.4 秒一次的 `hostapd state is UNKNOWN` ↔ `chan_switch` 死循环。
- **消除误踢 Wi-Fi 的守护重启**：移除 `cockpit-supervisor.sh` 中基于 `hostapd state is UNKNOWN` 计数触发 `sv restart qtcar-connman` 的激进逻辑，改为定期确保 `/run/hostapd-bridge` 拦截完好。

### 语音代理开机/重启自动恢复修复
- 修复 `root-cockpit.mjs` 中 `autoRestoreVoiceMode()` 的持久化配置读取路径，优先读取车机实际持久化文件 `/home/tesla/.cockpit/voice_config.json`，实现重启或升级后自动恢复 `gemini-proxy`（`3.1.1` 低延迟版）与 `/etc/car-assist.vars` 热挂载。

---

## v3.1.0 (2026-12-30)

### 正式语义化版本号升级
- 结束 `-rc` 候选版本后缀，正式升级为 `3.1.0`；重构 `build.py` 版本校验与同步正则，支持任意 `X.Y.Z` 正式语义化版本号。

### CarPlay 桌面图标与 QtCar 集成修复
- 修复 `allplay_sched4.cpp` 与 `layout_controller.cpp` 内部查找名称与 `app.conf`（`name="CarPlay"`）不一致导致的 `allplay-sched4` 无限轮询 `ai=(nil)`、桌面缺少 CarPlay 图标、以及 `allplay-rootd` 高频切换 QtCar AppArmor 引发内核 `audit` 风暴与导航/媒体初始化卡住的问题。
- 保持 `allplay_schedule` 符号精确偏移 `0x2770`，确保平滑热替换无兼容性问题。

### Gemini Live 语音响应全链路低延迟优化
- **放宽关闭思考模式匹配**：`thinkingConfig: { thinkingBudget: 0 }` 默认覆盖所有 Gemini Live 模型（解决 `gemini-4-live`、`gemini-3.8-live` 等新版模型被旧过滤条件漏掉导致的 1–3 秒思考等待；仅当模型名含 `extended-thinking` 时保留扩展思考）。
- **上行音频消除 4KB 管道块缓冲**：为上行 `opusdec` 补齐 `LD_PRELOAD=libunbuf.so`，并将上行流式分片从 `3200B`（100ms）压缩至 `1280B`（40ms），减少 150–250ms 滞留与尾音阻塞。
- **下行编码器预热 + 20ms 低延迟帧**：收到 `interaction_start` 时后台预拉起 `opusenc`，首包 PCM 到达即写（消除冷启动 fork/exec 抖动），帧长从 `60ms` 降至 `20ms`（同步 Ogg 打包 `granuleStep=960`），同时缓存 `opusenc`/`opusdec` 路径。
- **热备 Live WebSocket 与 DNS 缓存**：`car-assist` 建立 `connected` 后即后台预建热备 Live 连接并在首轮无缝继承（首轮零握手延迟）；为 `generativelanguage.googleapis.com` 增加 5 分钟 IPv4 解析缓存。
- **精简 Prompt / 17 个工具 Schema + VAD 调优**：工具定义与系统规则压缩约 60% token、要求工具完成后极简确认，VAD `silenceDurationMs` 从 `320ms` 压至 `240ms`。

### Tailscale 详情页离线扫码二维码
- 新增后端接口 `GET /api/tailscale/info` 与 `POST /api/tailscale/login`，实时读取节点在线状态、Tailscale IP、主机名、SSH 端口及登录授权链接。
- 在「SSH 与 VPN」模块详情页新增 **「查看连接二维码」** 按钮（默认隐藏、点进详情再点击查看才渲染，关闭详情或切换模块自动收起，保护车内隐私）。
- 内置纯前端离线 ISO/IEC 18004 标准 QR Code SVG 生成器（零外部依赖、零外网请求），支持「SSH 扫码连接 (`ssh://root@<IP>:<PORT>`)」「节点 IP」「登录授权码 (`login.tailscale.com`)」三种模式一键切换。

### 车机守护与自动恢复加固
- `root-cockpit.mjs` 启动后新增 `autoRestoreVoiceMode()`，自动根据持久化的 `voice_config.json` 恢复 `gemini-proxy` 与 `/etc/car-assist.vars` 重定向，防止车机或 `QtCar` 重启后语音代理掉回原厂。
- `cockpit-supervisor.sh` 同步日志截断与 OOM 保护目标为 `/tmp/remote-screen-rtc.log` 和 `remote-screen-rtc`，并自动清理旧 WebCodecs 控屏残留文件。

---

## v3.0.0-rc4 (2026-12-30)

### CarPlay 显示布局与交互全面升级
- **底部 Dock 与内嵌工具栏 (`SETTINGS_DOCK`)**
  - 所有 viewArea 统一通告 `viewAreaStatusBarEdge=1`，由 iPhone 将 Dock/状态栏移至底部。
  - 在底部 Dock 空白区嵌入按钮：左侧 `26%` 为「全屏/收窄」、右侧 `74%` 为「设置」，命中区各为中心 `±64px`，适配任意 DPI 无错位。
- **左右满屏 Dashboard 与上下分屏切换共存**
  - 保留「分屏左右布局」开关与自定义 Display DPI（80–180，默认调整为 `132`，同步写入 `restart_media.sh` 默认值 `ALLPLAY_DISPLAY_DPI=132`）。
  - 开启左右布局（Area 2）时向 iPhone 通告 `1188×1000`（可见区 `1180×992`）紧凑宽屏 viewArea，触发宽屏 Dashboard（左侧地图、右上导航卡、右下音乐卡），右侧 `1180×1040` 窗口满高铺满（无黑边、无裁切，约 4.8% 轻微纵向拉伸，逆触摸坐标精确对齐）。
  - 关闭左右布局（Area 1）时保持原有上下布局。
- **隐藏工具栏开关 + 设置页 90% 统一缩放**
  - 高级功能底部新增「隐藏全屏/设置按钮」开关（持久化至 X11 属性 `_ALLPLAY_HIDE_TOOLBAR_V1` 与 `phone-state/hide_toolbar`）；开启后不绘制主界面按钮，仍保留右侧 `74% ±64px` 空白区隐形入口。
  - 设置页 `page_scale()` 统一乘以 `0.90`，文字、行高、图标、滚动与触摸映射共用同一比例。
- **全局 CarPlay 原生 Tesla 车标进设置**
  - AirPlay `/info` 通告 `oemIconVisible=true`、`oemIconLabel="Tesla"` 与 `120 / 180 / 256px` Tesla 图标（`oemIcons`）。
  - RTSP 主通道与 EventChannel 双路拦截 `POST /command` (`type == "requestUI"`)，经 `open_settings_req` 触发 `carplay-view` 立即打开 CarPlay 设置页，避免隐藏工具栏后找不到设置入口。
- **品牌统一与媒体体验修复**
  - 全面将用户可见名称与图标统一为 `CarPlay`（含 `app.conf`、桌面图标、设置标题），移除与 TeslaLab 重叠的 OTA 屏蔽与服务模式围栏选项。
  - 修复 CarPlay 与原生播放器切换时偶发播放 1 秒即暂停（消除冗余 `requestMediaSource("bluetooth")` AVRCP 暂停回路）。
  - 强制持续隐藏所有 `NowPlaying_BadgeContainer` 音质角标视图，解决切入 CarPlay 后原播放器音质标残留问题。
  - 无线 iAP2 通道补齐 `0x5000 / 0x5001 / 0x5002` 与 FileTransfer v1 声明，修复左下角原生播放器封面与曲目同步。

### AMD 硬件 H.264 30fps WebRTC 远程控屏 (`remote-screen-rtc`)
- **全新低延迟方案替代 VNC**：彻底移除 `x11vnc` / `vnc-touch-bridge` 方案，新增纯 Go 静态二进制 `remote-screen-rtc`（`pion/webrtc/v4` + 嵌入式浏览器端页面），支持通过 SSH 双端口隧道（`18890` / `18891`）高帧率查看与触控车机屏幕。
- **解决车机 GStreamer `ximagesrc` 内存泄漏**：定位并规避 `use-damage=0` 与 `endx/endy` 导致的 `9.2MB/帧`（`270MB/s`）泄漏；改由原生 `ximagesrc` 直出 `1920×1200 BGRx` 交给 GPU `vaapipostproc` + `vaapih264enc` 硬编码，去除 CPU `videoconvert`，稳态内存稳定在 `~74MB`（零泄漏）。
- **画质档位与多层安全防线**：提供 `fast (1280×800)` / `balanced (1440×900)` / `native (1920×1200)` @ 30fps 档位，集成 cgroup 内存限制、`oom_score_adj=+900`、`1200MB` 可用内存熔断、单实例互斥、ICE 断开即停采集；接入 TeslaLab「SSH 与 VPN」卡片一键启停。

### 车机稳定性加固与 Wi-Fi 修复
- **根治 CarPlay 热点联动引发的车机 Wi-Fi 反复断开**：补回 `cockpit-supervisor.sh` 生成的 `/run/hostapd-bridge` 转发分支（`else echo "$*" | /usr/bin/socat -t1 - TCP:modem:38890`），修复 `wifi-sap-power` 查询 `hostapd-bridge status` 返回空状态导致的 Wi-Fi 反复重启。
- **防重启 OOM 保护与恢复工具**：`cockpit-supervisor.sh` 增加常驻日志自动截断与 `oom_score_adj=+800` 分级保护；新增 `restore-all.sh` 一键恢复脚本。

### TeslaLab 控制台、FSD/APE、AI 语音与工具链
- **全新 UI 架构与车载高对比优化**：支持「融合 / 分栏」双布局即时切换、左侧图标自动展开与收起、独立日夜模式、高对比度文字与容器配色、Socat 通道自定义 IP/端口配置；首页总览与各模块卡片信息补全。
- **FSD / APE 状态监控与二次确认触发**：新增 `/api/fsd/ape/status` 与 `/api/fsd/ape/update`，展示 `ape` / `ape-b` 状态、生效授权类型、触发时间与到期时间；一键触发云端刷新增加两次确认防误触弹窗。
- **系统与服务内存监控**：`/api/sv/list` 新增递归进程树 RSS 内存统计并默认按内存从大到小排序，修复 `/service/getty` 失效软链导致服务列表被截断（143 → 310 项全量展示）的问题。
- **Apple Music 媒体库状态修复**：`patch_am_native.sh` 改为检测实际加载 `libQtCarMediaV2.so.1.0.0` / `libteslahook.so` 的 `QtCar` 主进程，消除「媒体库未加载」误报。
- **Grok + Gemini AI 语音控车扩展**：扩充完整车控命令集，新增自然语言路口导航转向指令（支持「下个路口左转/右转」及「前面两个/三个路口转向」等数字变量解析）。
- **Tailscale 套件打包集成**：内置 `tailscale-kit`（`tailscale`、`tailscaled`、`ts` 与 `sshd` 启动脚本，userspace 网络模式），支持局域网 P2P 直连与远程运维。

---

## v3.0.0-initial (2026-12-27)

- 初始提交 TeslaLab (`root-cockpit`) 源码与车机部署快照（`libteslahook.so` 12 符号热开关、SO 补丁中心、Apple Music 无损桥接、基础 AllPlay 与语音配置支持）。
