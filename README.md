# TeslaLab

TeslaLab 是一款特斯拉车载控制台，在同一页面管理车载应用、查看车辆配置和排查连接问题。

**[下载最新正式版](https://github.com/mymolasses/teslalab/releases/latest)** · [项目须知](#项目须知) · [AI 辅助安装](#ai-辅助安装与适配提示词一键复制发给你的-ai) · [功能概况](#功能概况) · [界面预览](#界面预览) · [FSD 降级处理](#fsd) · [Grok 套壳](#grok-gemini) · [Apple Music/Spotify 无损](#apple-music-无损播放) · [无线网络排查](#无线网络排查) · [功能清单](#功能清单) · [构建与发布](#构建与发布) · [更新日志](./CHANGELOG.md) · [友情链接](#友情链接与致谢)

> [!WARNING]
> **与其他车机项目混用前，请先确认功能是否重叠。** 多个项目同时修改 APE 同步、FSD 配置或网络代理，可能相互覆盖，导致开关反复变化、页面状态不一致或升级后功能异常。
>
> **TeslaLab 不推荐、不鼓励在未购买 FSD 或 EAP 的车辆上通过第三方工具解锁 EAP，也不为此类方案提供兼容性保证。** 请通过 Tesla 官方渠道确认车辆当前权益。
>
> 如果已安装其他项目，请先备份配置，记录各项目版本、启用项和异常发生时间。可自行请 AI 对照脱敏日志和配置差异，查明哪些项目在写入同一设置。请勿上传密钥、令牌或车辆识别码，也不要让 AI 在行驶中修改车机。

## 3.7.x / 3.6.x 近期更新

- **双唤醒词、语音启动 FSD 修复与 Gemini 防误打断（3.7.1）** 新增 `libwaketap.so` 无锁分流国区物理多麦阵列，实现「嘿特斯拉」与「Hey Grok」双唤醒词共存；修复语音「启动 FSD」因量产固件禁用 `navStartFSD` 导致误报成功的问题，改为前置校验 + `GUI_startFsdButtonPressed` 真实触发与状态回读；Gemini Live 默认启用车内防误打断参数（`START_SENSITIVITY_LOW`、`prefixPaddingMs: 250`、`silenceDurationMs: 400`）并修复左下角回复字幕；新增[车机开发与 XPin 安全规范](./docs/DEVELOPMENT_GUARDRAILS.md)。
- **XPin 全链路兼容修复（3.7.0）** 恢复安全版 `xpin_register.sh`（`flock` + `control` ioctl，保留外部清单、绝不读写 `exceptions`），并全面补齐无损音频、SO 区域解锁、LD_PRELOAD、SR 增强、Grok/豆包切换、行车记录仪时长、Gemini 代理、Tailscale、远程控屏与 CarPlay 在车机重启后 `XPIN=1` 下的自动白名单注册，避免重启后各项开关与服务启动失败。
- **智驾与导航（3.6.8）** 首页与 FSD 专题页的 APE 卡片集中展示 APE 等级、FSD 下发状态以及同步服务（`service-shell` / `odin-engine`）运行状态。部分算路、定位和充电站地图设置恢复为原厂值，降低长途导航卡顿和中控重启的风险。
- **音乐与无损（3.6.6–3.6.7）** 修复新车首次开启 Apple Music 无损未初始化原厂 `/opt/media-webapp` 导致所有音乐 App 异常的问题，增加挂载前 HTML 完整性门禁与还原卸载/清缓存；同步将 `apple-lossless-ui.js` 注入全部 Spotify 入口页并放宽 Spotify 离线无损接管超时（`1500ms → 6500ms`），新机直接打开 Spotify 首页即可自动生效 `country=CN → US` 与离线 FLAC 切换。
- **CarPlay** 新增 USB 有线连接，继续支持无线连接（注：Model Y L 新款前排蓝牙 `qca-elektra` / QCA6698 V2.1 上游 AllPlay 暂未适配，当前请使用后排蓝牙）。
- **离线升级** 移除车机在线升级入口，支持失败回退和中断恢复，升级成功后自动清理旧备份。

[查看各版本完整更新日志](./CHANGELOG.md) · [离线升级与恢复指南](./docs/UPGRADE_RECOVERY_CN.md) · [车机开发与 XPin 安全规范](./docs/DEVELOPMENT_GUARDRAILS.md)

## 项目须知

**已购买 FSD，但入口消失或 APE 从 ![self-driving](./docs/badges/self-driving.svg) 变为 ![enhanced](./docs/badges/enhanced.svg)？** [查看 FSD 降级处理说明 →](#fsd)

> [!CAUTION]
> **先核对固件，停稳并挂入 P 挡后再操作。** 项目适配基线为 **AMD MCU3 · 固件 `2026.26.200.11` · 内核 `5.4.302-INFOZ`**。其他固件、Intel MCU2 或 OTA 更新后的车机，请先重新核对兼容性，切勿直接套用原有补丁或偏移。v3.6.0 延续 v3.5.2 的本地回归（含 `libasound` 预加载、完整固件清理、原生弹窗样式、Apple Music 解除静音与凭据脱敏）。
>
> **300 车机请先阅读适配指南。** [200.11 所有 SO/二进制偏移清单与 300 车机 AI 适配提示词 →](./docs/PORTING_300_OFFSETS.md)。请勿直接套用 200.11 的偏移量。
>
> **300 车机启用涉及 `.so` 或 `LD_PRELOAD` 的功能前，必须逐项核对符号、Build ID 和偏移量。**
>
> - **`LD_PRELOAD` 劫持库**：`libteslahook.so`（33 个导出符号，覆盖地区解锁、Apple Music 歌词、挡内全屏、FSD 完整能力含 `hasFsdDestinationBehavior`、全量摄像头）、`libunbuf.so`（`fwrite`）。
> - **Qt / 原生二进制补丁**：`libQtCarGUI.so.1.0.0`、`libQtCarMediaV2.so.1.0.0`、`libQtCarUtils.so.1.0.0`、`libQtCarVAPI.so.1.0.0`、`QtCarServer`、`webrtc-comms`、`dashcamd`、`car-assist`、`libApVizGodot.so.1.0.0`（SR 增强）。
> - **CarPlay 原生视图**：`libAllPlayView.so` 强绑定 200.11 Qt 库 Build ID，300 车机必须基于对应固件库重新构建。

- **安装前**记录原版本和已启用模块，保存原始配置、旧安装包和回滚步骤。服务重载可能中断界面、音频或远程连接，请预留本地恢复方式。
- **升级后**点击首页版本号，核对前端、后端和构建编号。先确认原生功能正常，再逐项验证新增功能。
- **日志与配置**请保留在本地。提交 Issue 或向 AI 提问前，先移除 VIN、位置、账号、API Key、SSH 密钥、Tailscale 状态文件和设备证书。
- **不要采集 XPin 例外列表。** 项目在上述内核上记录过读取 `/sys/kernel/security/xpin/exceptions` 引发崩溃的风险。手动排查和自动诊断脚本都应跳过该文件。

> [!IMPORTANT]
> **请使用 AI 辅助安装。** 不同车机的固件版本、原厂二进制偏移、已安装组件和现有配置可能存在差异，请勿盲目照搬脚本或直接套用偏移。请将下方提示词完整复制发给你的 AI（配合只读 SSH 或导出的原车文件），让 AI 先比对原车状态、完成适配确认后再分步写入。

#### AI 辅助安装与适配提示词（一键复制发给你的 AI）

```text
请从 TeslaLab Releases 确认最新正式版本（如我指定版本则以指定标签为准），读取同版本源码、安装说明和 PACKAGES.sha256 清单，辅助我完成车机端安全性检查、适配分析与安装。
正式版入口：https://github.com/mymolasses/teslalab/releases/latest
300 固件适配清单：docs/PORTING_300_OFFSETS.md（目标标签下）
升级与恢复说明：docs/UPGRADE_RECOVERY_CN.md（目标标签下）

1. 【先只读分析，未经我确认不要写入】
   - 先读取车机完整固件号与构建号、MCU 架构（AMD/Intel）、内核版本、TeslaLab 当前版本与构建号、已挂载 bind-mount、runit 服务以及 SSH / Tailscale 当前托管方；无法确认的项标为未知。
   - 盘点待修改的原车配置、DataValue 基线、旧安装包与本地恢复入口，经我确认后再备份到 /home/tesla/（绝不修改只读根分区）。
   - 日志与输出自动脱敏，不上传 VIN、位置、令牌、SSH 私钥、Tailscale 登录状态或设备证书。

2. 【逐项对照原车差异，严禁盲套偏移】
   - 本仓库已验证基线为 AMD MCU3 · 2026.26.200.11 · 5.4.302-INFOZ；300 系列、Intel MCU2 及其他固件必须逐模块核对，200.11 偏移仅作对照。
   - 对每一项二进制/SO 补丁（deploy/scripts/patch_region_unlock.sh、patch_dashcam_limit.sh、patch_sr_enhance.sh、patch_am_native.sh、patch_grok_doubao.sh）和 LD_PRELOAD 钩子（src/hook/libteslahook.c），先在原车文件或只读导出的本地副本上核对：SHA-256、Build ID、目标符号/ABI、指令字节序列（orig hex）、code cave 空闲 padding（0xcc）和跳转相对偏移。
   - 若版本不一致或特征不匹配，必须重新反汇编定位新偏移并用 objdump 逐条核对后再给出方案；证据缺失的模块暂停启用。
   - CarPlay 原生视图（libAllPlayView.so）强绑定 Qt 库 Build ID，缺少对应固件构建时先跳过。

3. 【安全红线与连接保护】
   - 全程保持 XPIN=1，严禁读取 /sys/kernel/security/xpin/exceptions（部分 Tesla 内核 open 该伪文件会触发 xpin_sb_collect_exceptions 栈溢出 Kernel Panic），不要覆盖第三方 XPin 注册助手或切换 XPin 状态。
   - 所有涉及重启 QtCar / QtCarServer 或升级切换的操作，必须先确认车辆停稳并挂入 P 挡。
   - 保留现有 SSH 服务/密钥/端口、Tailscale 节点状态、API Key、wrapperToken、fc_payload.json 和 cockpit_cfg.json；独立服务模板默认停用，切换托管需在有备用连接的维护窗口单独确认。

4. 【输出对照表并分步验收】
   - 从正式 Release 选择轻量版或完整版并校验 PACKAGES.sha256（Tailscale 独立包仅用于补装）。
   - 先按「可直接复用 / 需要重新适配偏移 / 建议跳过 / 存在风险」输出完整对照表（含依据、预期变更、受影响服务与回退方案），经我确认后再逐项执行。
   - 升级前阅读目标包对应的 docs/UPGRADE_RECOVERY_CN.md。先解压到独立目录。使用支持 --offline-upgrade 的新版安装包按文档离线升级。不能向旧脚本传入新参数。不同入口的事务分别恢复，禁止混用。
   - 写入后核对前后端版本/构建号、配置回读、原有 SSH/Tailscale 连接及原生功能；健康检查失败时先查回退结果并停止后续操作。
```

### 功能概况

| 模块 | 主要功能 |
| --- | --- |
| 有线 / 无线 CarPlay | USB 有线优先、蓝牙前后排选择、车速 HUD、媒体卡片、DPI 与 Wi-Fi 信道 |
| Apple Music 与 Spotify | 显示双语歌词和[播放器音质标志](#apple-music-与-spotify-的音质标志)，管理无损播放与 USB 离线曲库 |
| AI 语音 | 复用原生 Grok 界面，支持原生豆包语音或自备 API Key 的 Gemini 语音控车。[查看模式与命令](#grok-gemini) |
| FSD 与 APE | 查看主备节点生效等级，排查已购 FSD 的配置与同步问题 |
| 驾驶与召唤解锁 | 解锁自动换挡、召唤距离解锁（`1000m` 距离 + `5.0m` 双入口方向偏移） |
| 手机 App 摄像头能力 | 解锁车机侧手机 App 行车记录仪、手机 App 实时哨兵摄像头 |
| 远程访问与维护 | 远程查看车机画面，管理 Tailscale，检查网络、资源占用和服务状态 |

> **手机 App 入口说明：** 车机侧解锁后，手机 App 端相关入口如需显示，可配合本仓库附带的 Loon 脚本 [docs/loon/tesla_flags.js](./docs/loon/tesla_flags.js)（纯 JS，无个人隐私，兼容 Loon / Surge / Quantumult X）打开。其中 **实时哨兵摄像头** 仍需修改手机 App（请自行研究），或直接使用快捷链接打开：
>
> ```text
> tesla://dog_mode/camera/车辆17位VIN
> ```

<details>
<summary><strong>展开查看 Loon 脚本解锁的入口明细与配置规则</strong></summary>

字段编号已对照 `TeslaV4Unreal 4.64.1` 字节码校验：

| 接口 | 字段 / 位 | 打开的手机 App 入口 / 能力 |
| --- | --- | --- |
| `/api/1/users/app_config` | `fsdStatistics`、`fsdAgreementEnabled` | FSD 统计页面与 FSD 协议入口 |
| `/api/1/users/app_config` | `enableFsdReferral`、`enableReferralLoyaltyEntry` | FSD 引荐与忠诚度入口 |
| `/api/1/vehicles/*/vehicle_data`（JSON） | `sentry_preview_supported`、`webcam_supported` | 哨兵预览与实时摄像头支持标记 |
| `vehicle_data` Protobuf `TOP 7 (VehicleConfig)` | `139 webcamSupported`、`172 sentryPreviewSupported`、`176 mobileDashcamViewerVersion`、`183 isChinaVehicle=0` | 摄像头支持、哨兵预览、**手机 App 行车记录仪查看器**、解除国行标记 |
| `vehicle_data` Protobuf `TOP 18 (VehicleDetail)` | `16 webcamAvailable`、`54 mobileDashcamViewerEnabled`、`70 fsdAppSupported`、`24 bit80` | 摄像头可用、**手机 App 行车记录仪开关**、FSD App 支持、车衣上传（`UPLOAD_CAR_WRAP`） |

Loon 配置示例（开启对应域名 MITM 后启用响应体改写）：

```ini
[Script]
http-response ^https://owner-api\.vn\.cloud\.tesla\.cn/api/1/(users/app_config|vehicles/[^/]+/vehicle_data) script-path=https://raw.githubusercontent.com/mymolasses/teslalab/main/docs/loon/tesla_flags.js, requires-body=true, timeout=10, tag=TeslaAppFlags

[MITM]
hostname = owner-api.vn.cloud.tesla.cn
```

</details>

[查看完整功能清单](#功能清单) · [Apple Music 无损准备说明](#apple-music-无损播放) · [排查无线 CarPlay 与 Wi-Fi 冲突](#无线网络排查)

### 界面预览

以下是 TeslaLab v3.6.6 控制台截图，使用模拟数据。**点击缩略图或标题，在本页展开大图，再次点击即可收起。**

<details>
<summary><strong>融合版控制总览 · 日间 / 夜间</strong><br>
<picture><img src="./docs/screenshots/hybrid-day.png" alt="融合版日间控制总览" width="47%"></picture> <picture><img src="./docs/screenshots/hybrid-night.png" alt="融合版夜间控制总览" width="47%"></picture>
</summary>

<picture><img src="./docs/screenshots/hybrid-day.png" alt="融合版日间控制总览" width="100%"></picture>

<picture><img src="./docs/screenshots/hybrid-night.png" alt="融合版夜间控制总览" width="100%"></picture>

</details>

<details>
<summary><strong>分栏版 FSD 与 APE 摘要 · 日间 / 夜间</strong><br>
<picture><img src="./docs/screenshots/split-day.png" alt="分栏版日间 FSD 与 APE 摘要" width="47%"></picture> <picture><img src="./docs/screenshots/split-night.png" alt="分栏版夜间 FSD 与 APE 摘要" width="47%"></picture>
</summary>

<picture><img src="./docs/screenshots/split-day.png" alt="分栏版日间 FSD 与 APE 摘要" width="100%"></picture>

<picture><img src="./docs/screenshots/split-night.png" alt="分栏版夜间 FSD 与 APE 摘要" width="100%"></picture>

</details>

[FSD 与 APE 详情](#ape) · [Apple Music 设置](#apple-music-settings) · [Apple Music 与 Spotify 顶栏](#spotify-home) · [左下角播放器音质标志](#audio-badges)

### 离线升级与恢复

**从 3.6.4 起，车机控制台不再提供在线整包升级。** 请先备份配置并核对安装包校验值，停稳挂入 P 挡后按[离线升级与恢复指南](./docs/UPGRADE_RECOVERY_CN.md)操作。请勿将新包覆盖解压到运行目录，或向旧版脚本传入新版参数。

### 如何选包

请在 [最新正式版的 Assets](https://github.com/mymolasses/teslalab/releases/latest) 中选择对应文件，主程序二选一。下载后用同一版本的 `PACKAGES.sha256` 核对文件。

| 使用场景 | 文件名前缀 | 包含内容 |
| --- | --- | --- |
| 日常升级或已安装 Tailscale | `root-cockpit-deploy-` · 约 11 MB | 轻量版，包含主程序和管理脚本 |
| 离线安装并使用 Tailscale | `root-cockpit-full-` · 约 50 MB | 完整版，另含两个 Tailscale 程序 |
| 已装轻量版，想离线补装 | `root-cockpit-tailscale-kit-` · 约 39 MB | 仅用于[同版本离线补装](#离线补装-tailscale)，不能单独安装 TeslaLab |

## FSD 配置下发、降级排查、屏蔽和拦截

[分享本节](https://github.com/mymolasses/teslalab#fsd) · [查看主备节点截图](#ape)

> [!IMPORTANT]
> **使用前提：APE 状态为 ![self-driving](./docs/badges/self-driving.svg) + 完成 FSD 配置下发，缺一不可。** 只有主备节点生效等级均为 ![self-driving](./docs/badges/self-driving.svg)，同时车机端已完成对应的 FSD 配置下发，FSD 才能正常使用。

> [!CAUTION]
> **必须通过 Tesla 官方渠道购买 FSD，并确认当前车辆的 FSD 权益有效。** TeslaLab 不出售、不赠送 FSD，也不提供未购买 FSD 时开通或使用 FSD 的方法。**本地配置下发和屏蔽同步都不能替代官方授权。**

**多项目共存时，请先排除配置冲突。** 如果其他工具也在管理智驾配置，单凭一次回读无法判断哪一个项目最后写入。建议让 AI 先做只读排查，按时间对照各项目日志，确认每项设置由谁管理后再调整。以下说明仅适用于已购买 FSD 且权益有效的车辆。

**如何看懂 FSD 下发状态？** 首页和详情页根据 FSD 开关、界面开关、区域配置和国家代码这 4 项当前值判断。4 项均符合目标显示「已下发」，1 至 3 项符合显示「部分下发」，0 项符合显示「未下发」。有任何一项无法读取时显示「待核实」。这只反映当前配置，无法证明历史下发是否成功或官方权益是否有效。

### 第一步　查看 APE 生效等级

车辆停稳并挂入 P 挡后，打开 **FSD → APE / APEB 智驾授权状态**，点击 **刷新状态**。分别看主、备节点的**生效等级**（`effective`），再对照 Tesla App 中这辆车的购买记录。从 beta.6 起，首页和详情均按生效等级判断，缺失时不会拿永久配置代替。手动刷新前会提示等级变化风险，看到套餐提示可跳过。刷新只读取节点，不发起云端配置更新。

| 主、备节点的生效等级 | 如何判断 | 下一步 |
| --- | --- | --- |
| 均为 ![self-driving](./docs/badges/self-driving.svg) | 车端当前报告 FSD 等级 | 权益有效但车机仍缺少 FSD 入口时，检查本地配置 |
| 均为 ![enhanced](./docs/badges/enhanced.svg) | 车端当前报告增强版辅助驾驶（EAP）等级 | 若先前是 ![self-driving](./docs/badges/self-driving.svg)，可能发生了降级。先核对权益和云端配置 |
| 主备不一致、离线或缺少生效等级 | 无法确认当前等级 | 暂停下发，检查网络、配置来源及到期时间后重读 |

<a name="ape"></a>

#### FSD 与 APE 详情

页面顶部左侧显示 **APE 生效等级**，右侧显示 **FSD 配置下发状态**。下方可分别核对 APE 和 APEB 的生效状态。两张截图使用不同的模拟数据，日夜模式仅影响外观。

<details>
<summary><strong>日间 self-driving · 已下发（4/4）　/　夜间 enhanced · 部分下发（3/4）</strong><br>
<picture><img src="./docs/screenshots/ape-hybrid-day.png" alt="融合版日间 FSD 与 APE 详情，主备节点均显示 self-driving" width="47%"></picture> <picture><img src="./docs/screenshots/ape-split-night.png" alt="分栏版夜间 FSD 与 APE 详情，主备节点均显示 enhanced" width="47%"></picture>
</summary>

<picture><img src="./docs/screenshots/ape-hybrid-day.png" alt="融合版日间 FSD 与 APE 详情，主备节点均显示 self-driving" width="100%"></picture>

<picture><img src="./docs/screenshots/ape-split-night.png" alt="分栏版夜间 FSD 与 APE 详情，主备节点均显示 enhanced" width="100%"></picture>

</details>

### 第二步　按当前状态处理

**已购买，两个节点均为 ![self-driving](./docs/badges/self-driving.svg)，但车机没有 FSD 入口**

确认车辆、地区和固件支持相应功能，备份现有配置。若排查确认是本地配置缺失，可在 **FSD / Feature** 页面核对并下发对应的 FSD 配置。完成后回读配置并检查原生车机页面。若仍不可用，请停止重复下发，联系 Tesla 核实。

**已购买，生效等级从 ![self-driving](./docs/badges/self-driving.svg) 变成了 ![enhanced](./docs/badges/enhanced.svg)**

1. **核实原有 FSD 权益。** 在 Tesla App 选中当前车辆，确认已购买 FSD 且权益仍有效。仅凭 ![enhanced](./docs/badges/enhanced.svg) 无法判断是否由云端降级。
2. **可选：在 Tesla App 订阅或更换高级车载娱乐服务包。** 如果想尝试车主反馈的「先变更订阅、再手动刷新」流程，请在 App 中选中当前车辆，按现有订阅情况选择一种方式。

   - **尚未订阅**：可选择 [¥9.99/月的高级车载娱乐服务包](https://www.tesla.cn/support/1-year-premium-connectivity)。
   - **已有 ¥9.99 月包，想换套餐**：如果 App 提供 **¥34.99/月的高级车载娱乐服务包（爱奇艺黄金 VIP 会员版）**，可按页面提示切换。
   - **已有套餐，想继续使用原套餐**：也可以先取消自动续订，查看当前套餐的到期日。等 App 允许重新订阅时，再订阅原套餐。取消续订后，当前服务可能仍会持续到本期结束。

   等 App 显示新订阅或套餐变更已生效，再进行第 3 步。若不打算变更订阅，可直接手动拉取。

   > [!IMPORTANT]
   > 请先核对 [Tesla App 中的套餐、费用及续订条款](https://www.tesla.cn/support/connectivity)。以上套餐均不包含 FSD 权益。尚无官方依据表明更换套餐或重新订阅会触发 FSD 授权更新，也无法保证恢复为 ![self-driving](./docs/badges/self-driving.svg)。

3. **手动拉取云端配置。** 确认车机联网、同步服务正常。打开 TeslaLab 的 **FSD → APE / APEB 智驾授权状态**，点击 **获取云端配置** 并按提示确认。只点「刷新状态」不会向云端请求新配置。
4. **确认是否恢复。** 等待拉取完成，点击 **刷新状态**，分别查看 APE 和 APEB 的生效等级。页面提示「触发成功」不代表等级已经恢复。
   - **两个节点都恢复为 ![self-driving](./docs/badges/self-driving.svg)**：若车机仍未出现 FSD 入口，需要在 TeslaLab 的 **FSD / Feature** 界面上**手动下发 FSD 配置**，完成回读并确认入口生效。
   - **仍为 ![enhanced](./docs/badges/enhanced.svg) 或主备不一致**：暂停下发，不要反复购买套餐。保留脱敏后的节点状态、配置来源和刷新时间，联系 Tesla 核实。

### 屏蔽同步和拦截下发

这两个开关影响不同的链路。排查时请分别查看 APE / APEB 的生效等级和车机本地 FSD 开关。

| 功能 | 影响范围 |
| --- | --- |
| **屏蔽 FSD/APE 同步** | 暂停相关云端同步，目的是避免 APE / APEB 的生效等级随同步从 ![self-driving](./docs/badges/self-driving.svg) 降为 ![enhanced](./docs/badges/enhanced.svg)（EAP）。暂停服务也可能影响其他配置更新。 |
| **拦截下发** | 拦截车机收到的 Feature Configuration，目的是避免云端下发的配置关闭车机本地 FSD 开关。本地开关和 APE / APEB 生效等级需要分别核对。 |

**插卡说明仅适用于已购买 FSD 且当前权益仍有效的车辆。** 插卡使用时，如需同时防止 APE 等级被云端同步降级、以及本地 FSD 开关被下发配置关闭，需要同时开启 **屏蔽同步** 和 **拦截下发**。两项功能分别覆盖上述两条更新路径，实际生效状态以车机回读为准。需要重新拉取官方配置时，先恢复正常同步，再核对主备节点的生效等级。 [Tesla FSD 官方支持](https://www.tesla.com/support/fsd)

## Apple Music 无损播放

> [!IMPORTANT]
> **请自行准备 wrapper-lite 后端和剩余空间充足的 U 盘。** TeslaLab 提供车机端的播放和缓存功能，轻量版与完整版均不包含 wrapper-lite 后端服务。

| 准备项目 | 如何检查 |
| --- | --- |
| **wrapper-lite 后端** | 参考 [SyngUp/wrapper 的 lite 分支（GitHub）](https://github.com/SyngUp/wrapper/tree/lite) 自行部署，确保车机能访问该服务。在 Apple Music **设置 → wrapper-lite** 中核对后端地址和连接状态。 |
| **音乐 U 盘** | 准备车机可识别、可写入的 U 盘。默认音乐目录为 `/mnt/usb/Music`。在 **设置 → 下载与离线** 中查看 U 盘状态和可用空间。无损文件较大，请按计划保存的曲目数量预留空间。 |

**日常使用推荐优先播放 U 盘里的 FLAC。** 在网络稳定时先将常听的歌曲保存到 U 盘，在 **设置 → 下载与离线** 中保持「优先匹配 U 盘离线无损」开启。下次播放命中本地文件时，无需等待在线音频加载。

也可以在 **设置 → 音质与无损** 中开启「在线实时流接管」，在「播放降级策略」中选择「强制 FLAC」。在线播放受车机网络和后端连接质量影响，信号较弱或网络波动时可能起播慢、缓冲或卡顿，因此实时流接管默认关闭。

> [!NOTE]
> **关于 Apple Music 电台（Station）切歌时界面与实际播放错位：** 在播放 Apple Music 动态电台（如「某某歌单 Station」）时，原厂 MusicKit 会异步追加和重排队列，遇到网络波动或快速连点下一首时可能触发原厂队列位置错位（`Detected position mismatch`），表现为左下角歌名与实际出声曲目差一位。该现象为原厂电台队列行为（即使未触发无损接管也会出现）。建议日常直接播放固定歌单而非电台，切歌时稍作间隔；若已错位，切回上一首再切下一首或重新点选曲目即可重新对齐。

<a name="apple-music-settings"></a>

### Apple Music 设置预览

在 **音质与无损** 中选择播放策略，在 **下载与离线** 中确认 U 盘是否已挂载、剩余空间是否充足。以下两张截图使用实车安装的 Apple Music 增强脚本和车机样式在本地渲染，开关和 U 盘数据仅作示例。

<details>
<summary><strong>音质与无损 · 日间 / 下载与离线 · 夜间</strong><br>
<picture><img src="./docs/screenshots/apple-quality.png" alt="Apple Music 音质设置，包含在线实时流接管和播放降级策略" width="47%"></picture> <picture><img src="./docs/screenshots/apple-downloads.png" alt="Apple Music 下载设置，包含 U 盘状态和离线无损优先选项" width="47%"></picture>
</summary>

<picture><img src="./docs/screenshots/apple-quality.png" alt="Apple Music 音质设置，包含在线实时流接管和播放降级策略" width="100%"></picture>

<picture><img src="./docs/screenshots/apple-downloads.png" alt="Apple Music 下载设置，包含 U 盘状态和离线无损优先选项" width="100%"></picture>

</details>

<a name="spotify-home"></a>

### Apple Music 与 Spotify 顶栏

TeslaLab 在两个应用的**原生导航标题后面**依次追加 **歌词、下载、设置** 三个按钮，保留原有栏目的顺序。以下是车机夜间模式下的实车截图。

**Apple Music** · 原生栏目为「主页、最新、广播、库」，三个按钮紧接在「库」后面。

<details>
<summary><strong>Apple Music 顶栏</strong><br>
<picture><img src="./docs/screenshots/apple-home-nav.png" alt="Apple Music 顶栏，主页、最新、广播、库之后依次是歌词、下载、设置" width="52%"></picture>
</summary>

<picture><img src="./docs/screenshots/apple-home-nav.png" alt="Apple Music 顶栏，主页、最新、广播、库之后依次是歌词、下载、设置" width="100%"></picture>

</details>

**Spotify** · 原生栏目为「主页、浏览、我的收藏」，三个按钮紧接在「我的收藏」后面。

<details>
<summary><strong>Spotify 顶栏</strong><br>
<picture><img src="./docs/screenshots/spotify-home-nav.png" alt="Spotify 顶栏，主页、浏览、我的收藏之后依次是歌词、下载、设置" width="52%"></picture>
</summary>

<picture><img src="./docs/screenshots/spotify-home-nav.png" alt="Spotify 顶栏，主页、浏览、我的收藏之后依次是歌词、下载、设置" width="100%"></picture>

</details>

<details>
<summary>展开查看 Spotify 首页实车截图</summary>

<picture><img src="./docs/screenshots/spotify-home.png" alt="Spotify 首页与顶部导航" width="100%"></picture>

</details>

<a name="audio-badges"></a>

### Apple Music 与 Spotify 的音质标志

播放 Apple Music 或 Spotify 时，查看车机**左下角原生播放器**的音质标志，就能判断当前使用的音源。切换到蓝牙、CarPlay 等其他音源后，标志会隐藏。

实车夜间模式下，歌名前的红色 **AAC** 和绿色 **OGG** 分别表示 Apple Music 和 Spotify 原生音源。切换到 FLAC 无损音轨后，标志变为黄色 **FLAC**。

<details>
<summary><strong>Apple Music · AAC / Spotify · OGG / Apple Music · FLAC</strong><br>
<picture><img src="./docs/screenshots/apple-player-aac.png" alt="Apple Music 原生播放器，歌名前显示红色 AAC 标志" width="31%"></picture> <picture><img src="./docs/screenshots/spotify-player-ogg.png" alt="Spotify 原生播放器，歌名前显示绿色 OGG 标志" width="31%"></picture> <picture><img src="./docs/screenshots/apple-player-flac.png" alt="Apple Music 原生播放器，歌名前显示黄色 FLAC 标志" width="31%"></picture>
</summary>

<picture><img src="./docs/screenshots/apple-player-aac.png" alt="Apple Music 原生播放器，歌名前显示红色 AAC 标志" width="732"></picture>

<picture><img src="./docs/screenshots/spotify-player-ogg.png" alt="Spotify 原生播放器，歌名前显示绿色 OGG 标志" width="732"></picture>

<picture><img src="./docs/screenshots/apple-player-flac.png" alt="Apple Music 原生播放器，歌名前显示黄色 FLAC 标志" width="732"></picture>

</details>

以下是播放器在日间和夜间使用的音质标志。

| 日间 | 夜间 | 当前播放内容 |
| :---: | :---: | --- |
| ![AAC 日间](./deploy/am-lossless/badges/day/am_aac.png) | ![AAC 夜间](./deploy/am-lossless/badges/night/am_aac.png) | Apple Music 原生音源 |
| ![OGG 日间](./deploy/am-lossless/badges/day/am_ogg.png) | ![OGG 夜间](./deploy/am-lossless/badges/night/am_ogg.png) | Spotify 原生音源 |
| ![FLAC 日间](./deploy/am-lossless/badges/day/am_flac.png) | ![FLAC 夜间](./deploy/am-lossless/badges/night/am_flac.png) | 已切换到 FLAC 无损音轨 |
| ![ALAC 日间](./deploy/am-lossless/badges/day/am_alac.png) | ![ALAC 夜间](./deploy/am-lossless/badges/night/am_alac.png) | 已切换到 Apple 无损音轨 |
| ![ATMOS 日间](./deploy/am-lossless/badges/day/am_atmos.png) | ![ATMOS 夜间](./deploy/am-lossless/badges/night/am_atmos.png) | 杜比全景声音轨，标志表示音频格式，不代表无损等级 |

**为什么 Spotify 下载完成了还显示 OGG？** Spotify 在歌曲开始播放时匹配 U 盘缓存。若开播时没有匹配到无损文件，本次会继续播放原生 OGG，即使中途下载完成也不会切换。下次重新播放这首歌时，若匹配并成功播放本地 FLAC，标志就会变为 **FLAC**。

Apple Music 可在 **设置 → 音质与无损 → Apple Music 下载后立即切换** 中单独控制这一行为。该选项不影响 Spotify。

## 无线网络排查

> [!IMPORTANT]
> **重点：请将车机连接的 Wi-Fi 路由器固定设置为 `149` 信道（5 GHz / 5745 MHz）。**
> - 车机 **CarPlay 热点默认固定在 `149` 信道**；若路由器使用其他信道，开启 CarPlay 热点就会发生信道冲突，**必须把路由器也固定为 `149` 信道才能共存**。
> - 即使路由器 Wi-Fi 已固定为 `149` 信道，仍可能偶发小概率 bug（如断连或车机 Wi‑Fi 开关异常关闭），请结合下方排查表自行解决。

无线 CarPlay 使用车机热点连接 iPhone，同时车机还可能通过自己的路由器上网。打开 TeslaLab 首页的 **无线 CarPlay** 卡片，查看两条连接的实际信道。

```text
Wi-Fi 149 (5745 MHz) · 热点 149 · 同信道
```

左侧 **Wi-Fi** 是车机连接的外部路由器，右侧 **热点** 是车机提供给 CarPlay 的无线网络。

1. **固定路由器信道为 `149`。** 在路由器管理后台将 **5 GHz 主信道**从「自动」固定为 **`149`（5745 MHz）**（修改前记下原值，保存时连接会短暂中断）。
2. **连接无线 CarPlay 后复查。** 打开 TeslaLab 首页 **无线 CarPlay** 卡片，等热点稳定后确认两边实际显示「**同信道**」（`Wi-Fi 149 · 热点 149`）。若仍显示「异信道」，先检查路由器是否自动切走了信道。
3. **测试共存与联网。** 分别测试 CarPlay 音频与车机联网；如偶发小概率 bug（同信道下仍断连或 Wi‑Fi 被关），按下方排查表自行定位解决。

| 现场现象 | 优先检查 |
| --- | --- |
| 持续异信道 | 记录两边读数，复查路由器重启后是否自动换信道 |
| 已同信道，车机 Wi‑Fi 开关却关闭 | 记录时间、挡位、热点和休眠唤醒状态，对照车机网络管理日志 |
| 车机 Wi‑Fi 仍连接，同一路由器下的设备都无法上网 | 检查路由器上行、DNS 和代理出口，并对照直连结果 |
| 仅 CarPlay 断开，其他设备上网正常 | 检查手机与车机热点的连接、热点恢复状态和 AllPlay 日志 |

[信道检测源码](./src/components/wifi-channels.js) 会在持续观测到同一组异信道至少 30 秒后标记「持续异信道」。该检测只报告状态，不会替你更改路由器信道。

## 功能清单

### 1. 控制台与运行架构
- **1.1 车载 Web 控制台**（`src/ui/index.html`、`deploy/root-cockpit.mjs`）
  - 融合 / 分栏双布局、日夜主题切换、高对比车载交互、Bento 总览卡片。
  - 原生 `custom.cockpit` WebApp 零根分区挂载（bind-mount `web-apps` 与沙箱 `chromium-webapp-*.vars`）。
  - 快捷终端、命令历史、系统与服务监控（全部 runit 服务 + 递归进程树 RSS 内存排序，自动过滤失效软链）。
- **1.2 常驻守护与单项维护**（`cockpit-supervisor.sh`、`tl-service`）
  - `runsvdir-cockpit` 常驻守护，支持 `console` / `music` / `gemini` 独立状态查询、重载与热升级（自动备份与回滚）。
  - `pkill` 安全字符类匹配，避免误杀外部 SSH 会话。
- **1.3 本地源码的 XPin 共存调整**
  - 保留已有第三方注册、辅助脚本和临时文件。启动新组件时使用车机现有的执行策略。需要替换原厂组件的可选补丁在检测到 XPin 时会停止应用，并保留当前服务。
  - 自动恢复 Tailscale 时复用已有运行文件。控屏升级会先检查候选程序，健康检查失败后恢复原文件及运行状态。源码中的变更尚未打进 v3.6.2 的下载包。
- **1.4 轻量化发布与一键部署**
  - 主包 `root-cockpit-deploy-<ver>.tar.gz`（**`11M`**），不含 `tailscale` / `tailscaled` 二进制。
  - 独立固定组件包 `tailscale-kit-amd64-1.106.6.tar.gz`（`39M`），按需下载复用。
  - 安装时保留已有的 `/home/tesla/xpin_register.sh`。Gemini 文件同步和进程启动沿用车机现有的执行策略。

### 2. FSD 与 APE 智驾管理

操作前请阅读 [FSD 配置下发、降级排查、屏蔽和拦截](#fsd)。

- **2.1 APE / APEB 授权状态监控**（`/api/fsd/ape/status`）
  - 实时读取主节点 `ape:8901` 与备节点 `ape-b:8901` 的生效等级、永久/覆盖配置、硬件版本、配置源、触发时间与到期时间。
- **2.2 一键触发配置刷新**（`/api/fsd/ape/update`）
  - 唤醒 AP 并向 APE / APEB 发送 `/settings/update` 拉取最新配置，内置两次确认防误触弹窗。
- **2.3 屏蔽 FSD / APE 同步开关**（`/api/fsd/ape/sync`）
  - 一键停止/恢复 `service-shell` 与 `odin-engine` 服务（`sv stop/start`），实时展示徽章（`同步运行中` / `部分屏蔽` / `同步已屏蔽`）与两个服务的各自运行状态。状态未知时禁用操作，待刷新确认。
- **2.4 FSD / Feature 批量配置管理**（`apply_feature_norestart.sh`）
  - 置顶核心 DataValue 实时状态与全部 88 项下发选项浏览、免重启 DB+DV 一键应用、DB 备份还原。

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

- USB 有线及无线连接，首次视频会话超时自动重连一次，拔线时统一清理资源。适配 AMD 2026.26.200.11。
- TeslaLab 首页 CarPlay 模块可配置有线优先、全屏车速/AP 状态、原车媒体卡片、HFP 与蓝牙控制器。HFP 默认关闭。
- 前排蓝牙需要原车控制器允许交接，强制模式不可用时切回自动并重启 CarPlay。
- **6.1 布局与分辨率**
  - 底部 Dock 布局（`viewAreaStatusBarEdge=1`），左右满屏 `1188×1000` / 上下分屏切换，自定义 Display DPI（70–180，默认 `132`）。图标偏大可先试 90，再试 70，重启 CarPlay 后观察分屏布局。
  - CarPlay 蓝牙控制器默认自动选择，也可强制前排或后排。保存后重启 CarPlay 生效。如果指定控制器不可用，请切回自动。此选项只控制蓝牙配对，通话麦克风单独设置。
- **6.2 隐藏工具栏与原生车标入口**
  - 支持隐藏全屏/设置按钮，保留右侧空白隐形设置入口与左侧全屏/收起操作，App 列表提供原生 Tesla 车标进设置页。
- **6.3 媒体兼容与 Wi-Fi 信道观测**
  - 修复与原生音乐播放互斥、音质角标残留与 iAP2 封面/元数据传输；控制台实时展示原厂报告的 Wi-Fi 与热点信道（`[wifi-channels]`）。[查看信道 149 的适用条件及断网排查](#无线网络排查)

### 7. Apple Music 无损音频与原生 UI（`deploy/am-lossless/`、`patch_am_native.sh`）

[查看 wrapper-lite、U 盘准备及在线 FLAC 播放建议](#apple-music-无损播放)

- **7.1 无损音频桥接与 WASM 解码**（`am-lossless-bridge.mjs`）
  - FLAC / EC3 解码与播放桥接、离线下载队列管理、USB 曲库支持。
- **7.2 原生 UI 注入**
  - 双语逐字歌词（`yrc`）、音质徽章、顶栏导航补丁与播放停止守卫。

<a id="grok-gemini"></a>

### 8. AI 语音代理（原生 Grok 界面）

TeslaLab 复用车机原生 Grok 的入口与界面。可在该界面使用以下两种语音接入。

| 接入方式 | 能力 |
| --- | --- |
| Grok 界面 + 原生豆包语音 | 使用车机原生豆包语音对话。当前接入暂不支持控车。 |
| Grok 界面 + Gemini | 使用自备的 **Gemini API Key** 进行语音对话，支持通过车机接口执行语音控车命令。项目当前仅实现 Gemini 第三方 API 接入。其他 API 可用 AI 辅助自行开发适配。 |

在 TeslaLab 的 AI 语音配置中填入自己的 Gemini API Key，然后选择 Gemini 模式。语音代理的运行取决于车机现有执行策略。

#### Gemini 语音命令示例

| 功能 | 可以这样说 |
| --- | --- |
| 导航 | 「导航回家」「导航去公司」「取消导航」「添加一个途经点」「下个路口右转」「第二个路口左转」「避开高速」「切换地图朝向」 |
| 空调和座椅 | 「空调调到 23 度」「加大风量」「打开前挡除雾」「打开后窗除雾」「打开主驾座椅加热」「打开座椅通风」「打开方向盘加热」 |
| 车身 | 「打开手套箱」「打开后备箱」「打开前备箱」「折叠后视镜」「关上车窗」「锁车」「打开儿童锁」 |
| 灯光和雨刷 | 「打开雨刷」「切换大灯模式」「打开阅读灯」「打开氛围灯」 |
| 充电 | 「打开充电口」「把充电上限设为 80%」「把充电电流设为 16 安」 |
| 屏幕与记录 | 「把屏幕亮度调到 50%」「切换到深色模式」「开启哨兵模式」「保存行车记录仪片段」 |
| 媒体与应用 | 「把音量调低」「静音」「切换音乐来源」「搜索并播放一首歌」「打开玩具箱」 |
| 电话 | 「打电话给某某」「拨打某个号码」 |

实际能否执行取决于车型、固件、当前车辆状态和车机接口的返回。实现见 [语音工具源码](./gemini-proxy/tools.go)。

- **8.2 双唤醒协调与字幕诊断**（`3.4.4`+）
  - 拆分唤醒会话（`10s`）与麦克风会话（`90s`）超时；owner-scoped 播放保护防止旧轮次误清。
  - `vehicle()` 前置检测通话/休眠状态与 PipeWire 麦占用；`pw-record` `6s` 看门狗与阶梯重连退避（`3/5/10/20/30/60s`）。
  - 原生字幕时序与 `caption_offset_ms`（`±500ms` 钳位）及运行诊断指标（`first_ms`、`cue_late_ms`、`rss_kb`、`fds` 等）。
  - *`3.5.1` 已修复：`Hey Grok` 加载 `libSnsrJNI.so` 前先以 `RTLD_GLOBAL` 预加载 `/usr/lib/libasound.so.2`，解决 `undefined symbol: snd_pcm_hw_params_any`。*

### 9. AMD 硬件 H.264 WebRTC 远程控屏（`remote-screen-rtc/`）
- 纯 Go + `pion/webrtc/v4`，通过 `vaapipostproc` + `vaapih264enc` 硬件编码推流，DataChannel 回注 `/dev/input/event2` 触摸。
- 3 档画质（`fast 1280×800` / `balanced 1440×900` / `native 1920×1200` @ 30fps），支持 cgroup 内存封顶、OOM 保护、残余内存熔断与断开即停。

### 10. 行车记录仪、抓包与网络工具
- **10.1 行车记录仪时长解锁**（`patch_dashcam_limit.sh`）：解除默认 24 小时循环录制限制。
- **10.2 抓包与诊断**（`cap_run.sh`）：内置抓包启动与管理。
- **10.3 Tailscale 与内置 SSH（按需下载）**（`tailscale-kit/`）
  - userspace 模式 `tailscaled` + SOCKS5/HTTP 代理 + 独立 `sshd`（默认 `2222` 端口），二维码登录与节点状态面板。
  - 未安装二进制时在 TeslaLab 控制台点击「下载安装 Tailscale」自动拉取 `tailscale-kit-amd64-1.106.6.tar.gz`、校验 SHA-256并尝试启动。

#### Tailscale 与 SSH 独立托管（开发版）

`tailscale-kit/services/` 提供两个独立的 runit 服务定义，分别托管 Tailscale 和套件内 SSH。两者使用原有的节点状态、密钥和端口。系统 SSH 不归套件 SSH 服务管理。车机面板显示服务的托管方式。

安装脚本只暂存模板，模板默认停用。使用车机已有且获授权的服务管理入口注册对应服务后，TeslaLab 会停止为该组件自动拉起旧实例。存在第三方同名服务时，TeslaLab 保留它并拒绝控制。已有的旧实例仍继续运行。首次迁移需确认车机运行的 supervisor 已更新到识别独立服务的版本，再在有备用连接的维护窗口内完成停旧、启新和验证。在线升级控制台不会注册系统服务或重启现存连接。

目前只验证了本地服务控制逻辑和进程归属检查。目标固件上的服务注册、开机托管和休眠恢复仍需验证。

---

## 离线补装 Tailscale

离线补装时，将独立包放到有足够剩余空间的持久存储，并使用主程序已安装的管理脚本。以下以 3.6.4 为例，请按实际版本替换文件名。不要把组件包直接解压覆盖主程序的发布清单。

```sh
sh /home/tesla/tailscale-kit/bin/install-kit.sh --offline /home/tesla/root-cockpit-tailscale-kit-3.6.4.tar.gz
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

## 友情链接与致谢

TeslaLab 在开发过程中参考了以下两个项目，感谢作者和社区的开源分享。

- [jiahao2333 / PlaidBox-Apps](https://github.com/jiahao2333/PlaidBox-Apps) · PlaidBox 车载应用与社区项目
- [XiaoMiku01 / allplay-tesla](https://github.com/XiaoMiku01/allplay-tesla) · 特斯拉车机上的 AllPlay 与无线 CarPlay
