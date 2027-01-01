# 200.11 基线所有 `.so` / 二进制补丁与 `LD_PRELOAD` 清单（及 300 车机适配提示词）

> **重要警告（300 车机必须参考）**  
> 以下所有**文件偏移量（offset）、代码洞（cave）地址、原字节签名与 Build ID** 均仅适用于 **`AMD MCU3 · 2026.26.200.11 · 内核 5.4.302-INFOZ`** 基线。  
> **300 车机（或任何其他版本固件）严禁直接套用本文中的数字偏移！** 必须按文末提示词提取本机固件重新按**符号名 + 指令特征**定位、验证并生成自己的补丁清单。

---

## 一、`LD_PRELOAD` 动态劫持库（一般跨小版本兼容性最好）

### 1.1 `libteslahook.so`（源码：`src/hook/libteslahook.c`）

通过 `LD_PRELOAD` 按 **C++ 导出符号名**劫持（不依赖硬编码偏移），绑定挂载至 `/usr/lib/libsyslog-ratelimited.so`。只要 300 固件导出同名符号且签名不变即可复用：

| 分组 | 导出符号（mangled） | 语义 / 函数 | 实时热开关文件（`/run/cockpit/`） |
| :--- | :--- | :--- | :--- |
| **地区解锁 (9)** | `_ZN12VehicleUtils19isSmartShiftAllowedEv` | Smart Shift | 存在 `hook_disable_region` 或 `hook_disable_smart_shift` 回退原厂 |
| | `_ZN12VehicleUtils30isAutoshiftDriveReverseAllowedEv` | 自动换挡 D/R | `hook_disable_autoshift_dr` |
| | `_ZN12VehicleUtils28spotifyVehicleAccountAllowedEv` | Spotify 车载账号 | `hook_disable_spotify_account` |
| | `_ZN12VehicleUtils17spotifyWebAllowedEv` | Spotify Web | `hook_disable_spotify_web` |
| | `_ZN12VehicleUtils19youTubeMusicAllowedEv` | YouTube Music | `hook_disable_yt_music` |
| | `_ZN12VehicleUtils15hasWebcamLocaleEv` | 车内摄像头地区 | `hook_disable_webcam` |
| | `_ZN12VehicleUtils14caraokeAllowedEv` | 卡拉 OK | `hook_disable_caraoke` |
| | `_ZN12VehicleUtils22hasMobileDashcamViewerEv` | 手机查看哨兵 | `hook_disable_mobile_dashcam` |
| | `_ZN12VehicleUtils9hasFsdAppEv` | FSD App 入口 | `hook_disable_fsd_app` |
| **Apple Music MediaV2 (2)** | `_ZNK7MediaV227ChromiumAppSourceController10showLyricsEv` | 显示歌词按钮 | `hook_disable_am` 或 `hook_disable_am_show_lyrics` |
| | `_ZN7MediaV227ChromiumAppSourceController12onSendLyricsERK7QStringS3_` | 转发至 `QQMusicWebSourceController::onSendLyrics` | `hook_disable_am` 或 `hook_disable_am_send_lyrics` |
| **高级热开关 (2)** | `_ZN12VehicleUtils35isServiceModeAllowedOutsideGeofenceEv` | 服务模式脱离围栏 | 存在 `hook_enable_geofence` 返回 `1` |
| | `_ZNK26VersionInfoAndReleaseNotes34shouldRequestCurrentServiceFirmareEv` | 跳过软件页自动查 OTA | 存在 `hook_block_ota` 返回 `0` |
| **挡内全屏 (1)** | `_ZN12VehicleUtils27fullscreenAppsInGearAllowedEv` | 行驶挡内应用全屏 | 存在 `hook_enable_fullscreen_in_gear` 返回 `1` |
| **FSD 完整能力 (9)** | `_ZN12VehicleUtils15allowFSDControlEv` | 允许 FSD 控制 | 存在 `hook_enable_fsd_full` 返回 `1` |
| | `_ZN12VehicleUtils18allowAutoEnableFsdEv` | 允许自动启用 FSD | 同上 |
| | `_ZN12VehicleUtils19hasStartFsdFromParkEv` | P 挡启动 FSD | 同上 |
| | `_ZN12VehicleUtils27startFsdFromFsdPanelEnabledEv` | FSD 面板启动 | 同上 |
| | `_ZN12VehicleUtils32enableStartFsdFromParkPreferenceEv` | P 挡启动偏好 | 同上 |
| | `_ZN12VehicleUtils25hasFsdDestinationBehaviorEv` | **「在目的地」驻车/靠边选项界面**（原厂额外校验 `VAPI_countryCode != "CN"`） | 同上 |
| | `_ZN8DasUtils23startFsdFromParkEnabledEv` | DAS P 挡启动 | 同上 |
| | `_ZN8DasUtils18hasFullSelfDrivingEv` | DAS FSD 能力 | 同上 |
| | `_ZN8DasUtils22fullSelfDrivingEnabledEv` | DAS FSD 启用 | 同上 |
| **全量摄像头 (10)** | `_ZN12VehicleUtils21hasWebcamCapabilitiesEv` | 摄像头能力 | 存在 `hook_enable_camera_full` 返回 `1` |
| | `_ZN12VehicleUtils16hasWebcamFeatureEv` | 摄像头特性 | 同上 |
| | `_ZN12VehicleUtils26mobileDashcamViewerEnabledEv` | 手机哨兵开关 | 同上 |
| | `_ZN12VehicleUtils24hasSentryPreviewsEnabledEv` | 哨兵预览启用 | 同上 |
| | `_ZN12VehicleUtils24hasSentryPreviewsFeatureEv` | 哨兵预览特性 | 同上 |
| | `_ZN12VehicleUtils20webcamSupportsSelfieEv` | 自拍支持 | 同上 |
| | `_ZN12VehicleUtils26isSelfieRecordingSupportedEv` | 自拍录制 | 同上 |
| | `_ZN12VehicleUtils23remotePhotoboothEnabledEv` | 远程拍照亭 | 同上 |
| | `_ZN12VehicleUtils20isCabinCameraEnabledEv` | 舱内摄像头 | 同上 |
| | `_ZN14WebCamSettings11isAvailableEv` | WebCam 设置页可用 | 同上 |

### 1.2 `libunbuf.so`（源码：`gemini-proxy/libunbuf.c`）

- 劫持符号：`fwrite(ptr, size, nmemb, stream)` → 写入后立即调用 `fflush(stream)`，用于无缓冲输出日志/数据。跨版本几乎无依赖。

---

## 二、二进制与 `.so` 偏移补丁总表（200.11 基线，300 车机必须重算）

### 2.1 `deploy/scripts/patch_region_unlock.sh`（地区 / 召唤 / Wi-Fi / 座椅面板）

| 目标文件 | 补丁名 | 文件偏移 | 长度 | 原字节（hex） | 补丁字节（hex） | 说明 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `/usr/tesla/UI/lib/libQtCarGUI.so.1.0.0` | `SmartSummonLeashTravel(1000m)` | `0x02d42fe1` | 18B | `c5f857c06685c90f85b2010000c5fa114318` | `c7431800007a449090909090909090909090` | 召唤行驶距离上限改 `1000.0f` |
| `/usr/tesla/UI/lib/libQtCarGUI.so.1.0.0` | `SmartSummonLeashProximity(1000m)` | `0x02d43001` | 18B | `c5f857c06685c90f8582010000c5fa11431c` | `c7431c00007a449090909090909090909090` | 召唤接近距离上限改 `1000.0f` |
| `/usr/tesla/UI/lib/libQtCarGUI.so.1.0.0` | `WifiSapCoexist` | `0x02ad179d`（改 `0x02ad17a2`） | 12B（改 1B） | `41f6442434010f857a0f0000` | `41f6442434000f857a0f0000` | `WifiManager::wifiDependencyChanged()`，避免非 P 挡开 SAP 关 Wi-Fi |
| `/usr/tesla/UI/lib/libQtCarGUI.so.1.0.0` | `SeatKeepPanel1` | `0x0351c0be` | 6B | `0f841c040000` | `e91d04000090` | `Model3ControlsPanel` 保留 `SeatsControlsPanel` |
| `/usr/tesla/UI/lib/libQtCarGUI.so.1.0.0` | `SeatKeepPanel2` | `0x0351c656` | 6B | `0f85a5feffff` | `e9a6feffff90` | 同上 |
| `/usr/tesla/UI/lib/libQtCarGUI.so.1.0.0` | `ForceSeatUI_GUI`（35 处 `je` → `NOP`） | 见下表 2.1.1 | 2B/6B | 各自原 `je` | `9090` / `909090909090` | 强制保留座椅 UI |
| `/usr/tesla/UI/bin/QtCarServer` | `hasWebcamLocale` | `0x00c24630` | 6B | `55534883ec28` | `b801000000c3` | `mov eax,1; ret` |
| `/usr/tesla/UI/bin/QtCarServer` | `hasMobileDashcamViewer(CN->OK)` | `0x00c183f7` | 2B | （见脚本 `patch_jmp27`） | `eb27` | 跳过 CN 地区限制 |
| `/usr/tesla/UI/bin/QtCarServer` | `getEstimatedWGSLoc` | `0x009a29cb` | 2B | — | `eb93` | 跳过 WGS 坐标偏移 |
| `/usr/tesla/UI/bin/QtCarServer` | `RemoteSummon` 坐标偏移（8 处 cave/site） | `0x00972944`, `0x0091dbc5`, `0x00b48bce`, `0x011a06c1`, `0x00edf701`, `0x011a0042`, `0x0098a2b4`, `0x00991d9d` | 30–75B | 见脚本 `ORIG_P10M_*` | 见脚本 `PATCH_P10M_*` | 手机坐标相对车机偏移（300 固件必须重找 code cave 与相对跳转） |
| `/usr/tesla/UI/lib/libQtCarUtils.so.1.0.0` | `ConfigNoRestart` | `0x47cfa7`（`4706215`） | 5B | `e8a474e3ff` | `b801000000` | 配置变化不自动重启 `QtCar` |
| `/usr/tesla/UI/lib/libQtCarVAPI.so.1.0.0` | `inSummonRange` | `0x00ce68f3` | 6B | `c0e80283e001` | `b00190909090` | `AuthenticationStatusMessage::processMessage` |
| `/usr/tesla/UI/lib/libQtCarVAPI.so.1.0.0` | `ForceSeatUI_VAPI`（3 处 `je` → `NOP`） | `0xcedbfa`, `0xcede21`, `0xceea81` | 6B×3 | `0f8430080000`, `0f8489080000`, `0f8449010000` | `909090909090` | 强制座椅 UI |
| `/usr/bin/webrtc-comms` | `WebrtcWifiSummon` | `0x008ed180` | 2B | `745e` | `eb5e` | `BasicNetworkManager::ConvertIfAddrs`，跳过仅蜂窝网卡检查 |

#### 2.1.1 `ForceSeatUI_GUI` 35 处明细（`libQtCarGUI.so.1.0.0`）

```text
0x2477956:6:0f8444010000  0x26ab32f:2:744f          0x26ab84c:2:7432
0x26aecbf:6:0f849b000000  0x26b2ef0:6:0f84ea000000  0x26b3e3d:6:0f849d0f0000
0x26b4100:6:0f84aa0e0000  0x26b4b7a:6:0f8400020000  0x26b7864:2:747a
0x26b94bd:6:0f84fd000000  0x26bb9a6:6:0f84b4010000  0x26bc307:6:0f8473070000
0x26bcdfc:6:0f842e040000  0x26c0f6f:6:0f84cb000000  0x272908a:6:0f8420010000
0x2a1f617:2:7427          0x2f9595b:6:0f8486000000  0x2f97ac2:6:0f846d140000
0x2fa3c1a:6:0f8476060000  0x2fa91fa:6:0f8437010000  0x340d11b:6:0f845b080000
0x34b3eea:2:7454          0x34bec46:6:0f84ef040000  0x34dbcfe:2:7430
0x351f0de:6:0f84dc000000  0x35ab8a6:2:7428          0x37a43a1:2:744d
0x37a44c1:2:744d          0x37a4a87:2:7467          0x37aa69a:6:0f84b0020000
0x3f6f420:6:0f84da040000  0x412c65e:6:0f848c030000  0x412d7b5:6:0f8485000000
0x426c8a9:6:0f8431030000  0x4299c49:6:0f8441010000
```

### 2.2 Apple Music / Spotify 原生歌词与音质标志（`deploy/am-lossless/am-native-patches.tsv`，共 19 项）

| 目标 | 补丁名 | 十进制偏移（十六进制） | 长度 | 原字节 | 补丁字节（含 `alt`） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `media_v2` | `sendPlayerControls_1` | `15991144` (`0xf40168`) | 1B | `00` | `01` |
| `gui` | `lyrics_trampoline` | `84519168` (`0x509a900`) | 37B | 全 `00` | `55534889d54889f34883ec08e86fcb30fd4883c4084889ea4889de5b5d4889c7e91b8cdfff` |
| `gui` | `handleGenericMessage_nop` | `84144850` (`0x503f2d2`) | 6B | `0f8458f9ffff` | `909090909090` |
| `gui` | `injectTestJson_ret` | `76986496` (`0x496b880`) | 1B | `41` | `c3` |
| `gui` | `stub_new_lyrics` | `76986512` (`0x496b890`) | 94B | 见 TSV | 见 TSV |
| `gui` | `stub_ctrl_sel` | `76986640` (`0x496b910`) | 120B | 见 TSV | 见 TSV |
| `gui` | `stub_meta_sel` | `76986800` (`0x496b9b0`) | 108B | 见 TSV | 见 TSV |
| `gui` | `stub_meta_model` | `76986960` (`0x496ba50`) | 31B | 见 TSV | 见 TSV |
| `gui` | `stub_meta_dtor` | `76987024` (`0x496ba90`) | 30B | 见 TSV | 见 TSV |
| `gui` | `stub_pos_hook` | `76987088` (`0x496bad0`) | 87B | 见 TSV | 见 TSV |
| `gui` | `stub_prof_hook` | `76987328` (`0x496bbc0`) | 231B | 见 TSV | 见 TSV |
| `gui` | `badge_strings` | `76987712` (`0x496bd40`) | 106B | 见 TSV | `media/am_*.png` + `/tmp/am_open_tab` 字符串表 |
| `gui` | `hook_new_lyrics` | `84094448` (`0x5032df0`) | 5B | `c39066662e` | `e99b8a93ff`（alt: `e90b7b0600`） |
| `gui` | `hook_aq_sel` | `83882618` (`0x4fff27a`) | 7B | `803d68a9520000` | `e991c696ff9090` |
| `gui` | `hook_pos_changed` | `83884512` (`0x4fff9e0`) | 8B | `4157415641554154` | `e9ebc096ff909090` |
| `gui` | `hook_meta_load` | `82476920` (`0x4ea7f78`) | 12B | `beffffffff488d3deca928fd` | `e9333aacff90909090909090` |
| `gui` | `hook_meta_model` | `82478528` (`0x4ea85c0`) | 8B | `4156415541545553` | `e98b34acff909090` |
| `gui` | `hook_meta_dtor` | `82562928` (`0x4ebcf70`) | 7B | `488b05797c4e00` | `e91bebaaff9090` |
| `gui` | `hook_go_profile` | `83111504` (`0x4f42e50`) | 6B | `415541545553` | `e96b8da2ff90` |

完整字节序列以 [deploy/am-lossless/am-native-patches.tsv](../deploy/am-lossless/am-native-patches.tsv) 为唯一权威源。

### 2.3 行车记录仪循环上限（`deploy/scripts/patch_dashcam_limit.sh`）

| 目标文件 | 文件偏移 | 长度 | 原字节 | 补丁字节 | 说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/usr/bin/dashcamd` | `0x3fe49` (`261705`) | 12B | `ba180000004839d0480f47c2` | `b8 <le32 hours> 90909090909090` | 替换 24h 钳位为 N×24 小时 |

### 2.4 Grok 界面桥接国区豆包（`deploy/scripts/patch_grok_doubao.sh`）

| 目标文件 | 文件偏移 | 长度 | 原字节 | 补丁字节 | 说明 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/etc/car-assist.vars` | 文本配置 | — | `ASS_TYPE="grok"` | `ASS_TYPE="doubao"` | bind-mount `/run/car-assist.vars` |
| `/usr/bin/car-assist` | `0x12208ec` (`19007724`) | 8B | `488b8c24b8010000` | `e990000000909090` | `GrokModeEngaged` 跳过覆盖全局 assistant |
| `/usr/bin/car-assist` | `0x1234e44` (`19091012`) | 6B | `0f85df010000` | `e9e001000090` | 忽略 `GUI_assistant` 变更 |
| `/usr/bin/car-assist` | `0x1235072` (`19091570`) | 6B | `0f85f7320000` | `909090909090` | 忽略 `GUI_assistantVoiceID` 变更 |
| `/usr/bin/car-assist` | `0x12350a2` (`19091618`) | 6B | `0f8504310000` | `909090909090` | 忽略 `GUI_assistantPersonalityID` 变更 |

### 2.5 其他按 SHA-256 / Build ID 强校验的文件

- **SR 显示增强**（`deploy/scripts/patch_sr_enhance.sh`）：
  - `/usr/tesla/UI/lib/libApVizGodot.so.1.0.0`：`ORIG_LIB_SHA=2b302656634bd2acfbfc0e7c4e16c07c253bddf3503e00a7b60e6acda98faa6d`
  - `/usr/tesla/UI/assets/ap_visualization.zip`：`ORIG_ZIP_SHA=c87b77f94d0cb5871e52e81ac01ff29b68f5fd1f41a77a7e33fe004ced9eabf0`
- **CarPlay 原生视图**（`build.py` 强校验 `libAllPlayView.so` 绑定的 200.11 QtCar 库 Build ID）：
  - `c21fcac2164ca9884cc31bef9b8083fc172442c0`
  - `53113154a44b964212a9d756792645ac682ded0b`
  - `118ff227547a3546149b26cb24839423503523a1`
  - **300 车机必须重新核对对应 Qt 库 Build ID 并基于 300 SDK/库重新编译 `libAllPlayView.so`。**

---

## 三、300 车机自动定位偏移量与适配提示词（直接复制给 AI）

```markdown
请你作为资深 x86-64 Linux 逆向与兼容性工程专家，帮我将 TeslaLab 的 200.11 基线二进制/SO 补丁迁移适配到我的 300 固件车机。

### 严格安全前提
1. 绝对不要读取车机上的 `/sys/kernel/security/xpin/exceptions`（部分 Tesla 内核会触发栈溢出 Kernel Panic）。
2. 所有分析和补丁仅在只读导出的本地副本上进行，绝不修改只读根分区；未完成原字节校验前禁止写入或挂载。
3. 绝不直接套用 200.11 的任何数字偏移量！

### 参考基线文档
请先完整阅读本仓库中的 `docs/PORTING_300_OFFSETS.md`、`src/hook/libteslahook.c`、`deploy/am-lossless/am-native-patches.tsv` 以及 `deploy/scripts/patch_*.sh`。

### 我提供的 300 固件文件（请先确认以下文件与 SHA-256 / Build ID）
- `libQtCarGUI.so.1.0.0`
- `libQtCarMediaV2.so.1.0.0`
- `libQtCarUtils.so.1.0.0`
- `libQtCarVAPI.so.1.0.0`
- `QtCarServer`
- `webrtc-comms`
- `dashcamd`
- `car-assist`
- `libApVizGodot.so.1.0.0`（如需 SR 增强）

### 请你按步骤执行并输出完整报告

1. **校验 `LD_PRELOAD` 符号兼容性**
   - 用 `nm -D` 逐一核对 `src/hook/libteslahook.c` 中的全部 33 个导出符号在 300 固件库中是否仍存在、参数签名是否变化。
   - 明确区分「可直接复用」「签名有变化需改 C 源码」「符号已移除/改名」。

2. **按符号名 + 反汇编特征重新定位全部二进制补丁偏移**
   - `patch_region_unlock.sh`：
     - `SmartSummonLeashTravel` / `SmartSummonLeashProximity`（`1000m` 浮点常量与比较指令）
     - `WifiManager::wifiDependencyChanged()` 的 `WifiSapCoexist` 1B 标志位
     - `Model3ControlsPanel` 的 `SeatKeepPanel1/2` 跳转点
     - `ForceSeatUI_GUI` 与 `ForceSeatUI_VAPI` 所有对应 `je` 位置
     - `QtCarServer` 的 `hasWebcamLocale`、`hasMobileDashcamViewer`、`CarAPIUtils::getEstimatedWGSLoc` 及 `RemoteSummon` 坐标偏移 cave（按 300 实际 `0xcc` padding 重算相对 `jmp`/`call` 偏移）
     - `libQtCarUtils.so.1.0.0` 的 `ConfigNoRestart`
     - `libQtCarVAPI.so.1.0.0` 的 `AuthenticationStatusMessage::processMessage` (`inSummonRange`)
     - `webrtc-comms` 的 `BasicNetworkManager::ConvertIfAddrs` (`WebrtcWifiSummon`)
   - `am-native-patches.tsv`（全部 19 项）：在 `libQtCarMediaV2.so.1.0.0` 与 `libQtCarGUI.so.1.0.0` 中按原函数上下文、字符串引用与 `0xcc`/`0x00` 代码洞重新定位，并**重新计算所有相对 `e8`/`e9` 跳转和 RIP-relative 地址**。
   - `patch_dashcam_limit.sh`：在 `dashcamd` 中搜索 24 小时钳位模式 `ba 18 00 00 00 48 39 d0 48 0f 47 c2` 并确认周围逻辑。
   - `patch_grok_doubao.sh`：在 `car-assist` 中搜索 `GrokModeEngaged`、`GUI_assistant`、`GUI_assistantVoiceID`、`GUI_assistantPersonalityID` 对应分支。

3. **核对 Build ID 与可交付产物**
   - 提取 300 固件上述 Qt 库的 `GNU Build ID`，与 `build.py` 中 `libAllPlayView.so` 的校验值对比，明确列出需要重新编译的原生组件。
   - 输出**可直接替换进对应脚本和 `am-native-patches.tsv` 的 300 专用偏移表**（包含：目标文件、名称、文件偏移十六进制+十进制、VA、长度、原字节、新字节、校验状态）。
   - 对于任何无法 100% 确定等价语义的位置，必须标记为 `NEEDS_MANUAL_REVIEW`，严禁瞎猜填充。
```
