# TeslaLab (`root-cockpit`)

TeslaLab 车载控制台源码与部署包（当前版本 `3.3.3`，全程保持 `XPIN=1`，零只读根分区修改）。

## 3.3.3 本地构建

在仓库根目录运行 `sh release.sh`。需要 Python 3.12+、Go（支持竞态检测）、Node.js、Playwright 和 Chrome。产物在 dist。用 `shasum -a 256 -c PACKAGES.sha256` 在 dist 目录核对三个包。

| 文件名标识 | 使用场景 |
|---|---|
| lite | 包含管理脚本和默认配置，省略 tailscale 和 tailscaled。已在 /home/tesla/tailscale-kit/bin 安装这两个程序时更新脚本并保留程序及已有登录状态。未安装时跳过组件同步。 |
| deploy | 含完整 Tailscale 套件，适合首次启用或修复不完整的安装。 |
| tailscale-kit | 3.3.3 配套组件。空目录中先解压 lite，再解压同版本组件，合并得到完整部署树。组件本身没有主程序，不能单独当主包安装。 |

不要把轻量包覆盖解压到旧版完整目录，否则会留下旧套件。配置和登录状态保存在独立目录。升级前备份配置并在车辆停稳挂 P 挡后操作。三个增量包分别要求完整且未经修改的 3.1.1、3.2.3、3.2.5 基线。其他版本可用 `python3 delta.py --base 上一版的release.json`，暂不支持删除文件或轻量基线。

当前服务入口为 deploy/root-cockpit.mjs，由 Supervisor 管理。修改语音、首页、CarPlay、下载队列及离线记录优先编辑 src/components 对应模块，构建时将内容写入 BEGIN / END 标记之间。其他页面代码维护在 src/ui/index.html。

继承 3.2.0 的语音恢复和 CarPlay 启停优化。修复投屏会话覆盖、异常帧增长、语音预热与待机连接失效问题。旧下载接口限制并发和排队，离线清理由音乐桥调度。恢复 DPI 设置并统一计数。实车仍需验证服务重启、网络切换、投屏重连、语音连续追问和 U 盘挂载，首次验证请备份音乐文件及配置。

## 目录结构

- `src/hook/` — `libteslahook.c` 及构建脚本 `build_teslahook.py`（12 项 `LD_PRELOAD` 逐符号独立热开关）
- `src/ui/index.html` — 控制台前端源码（融合 / 分栏双布局、日夜主题切换、高对比车载交互、Bento 总览卡片）
- `remote-screen-rtc/` — AMD 硬件 H.264 30fps WebRTC 远程控屏服务端源码（纯 Go + `pion/webrtc/v4`，通过 `vaapipostproc` + `vaapih264enc` 零泄漏零 CPU 转换推流，DataChannel 直接回注 `/dev/input/event2` 触摸事件）
- `gemini-proxy/` — Grok + Gemini AI 语音控车与导航代理（含自然语言路口转向 / 多路口数字变量解析与工具调用）
- `deploy/` — 完整车机部署目录：
  - `root-cockpit.mjs` / `index.html` / `cockpit-supervisor.sh` / `restore-all.sh`
  - `bin/remote-screen-rtc` — 静态编译的 Linux amd64 WebRTC 远程控屏二进制
  - `allplay/` — CarPlay 定制运行集（底部 Dock、左右满屏 `1188×1000` / 上下分屏切换、隐藏工具栏开关、全局 Tesla OEM 图标进设置、媒体互斥与封面/角标修复）
  - `am-lossless/` — Apple Music 无损音频桥接与原生 UI 补丁
  - `tailscale-kit/` — 免根分区修改的 Tailscale（userspace 模式）与内置 SSHD 工具套件
  - `gemini-proxy/` — 编译后的 `gemini-proxy` 与 `libunbuf.so`
  - `lib/libteslahook.so` — 预编译 Hook 库
  - `scripts/` — 各项特性与服务管理脚本

## 核心功能

- **CarPlay 深度定制**
  - 底部 Dock 布局（`viewAreaStatusBarEdge=1`），全屏/收窄（26%）与设置按钮（74%）嵌入 Dock 空白区（`±64px` 命中区）。
  - 保留「分屏左右布局 / 上下布局」开关与自定义 Display DPI（80–180，默认 `132`）；左右分屏采用 `1188×1000`（可见 `1180×992`）紧凑宽屏 viewArea，触发 iPhone 左地图 + 右双卡 Dashboard 且右侧窗口满高零黑边。
  - 高级功能新增「隐藏全屏/设置按钮」开关（持久化至 `_ALLPLAY_HIDE_TOOLBAR_V1`），隐藏后仍保留 74% 空白区隐形入口，并在 CarPlay App 列表全局提供原生 **Tesla** 车标一键打开 CarPlay 设置页。
  - 修复与原生音乐播放互斥、音质角标残留与 iAP2 封面/元数据传输。
- **AMD 硬件 H.264 30fps WebRTC 远程控屏**
  - 替代传统 VNC，通过 SSH 双端口转发（`18890` HTTP / `18891` ICE-TCP）在浏览器中直接观看与触控车机屏幕。
  - 内置 3 档画质预设（`fast 1280×800` / `balanced 1440×900` / `native 1920×1200` @ 30fps），带 cgroup 内存封顶、OOM 分级保护（`oom_score_adj=+900`）、`1200MB` 剩余内存熔断、单实例互斥与断开即停采集。
  - 集成于 TeslaLab「SSH 与 VPN」卡片一键启停。
- **FSD / APE 授权管理与二次确认**
  - 实时读取 `ape` / `ape-b` 节点状态、生效授权类型、触发时间与到期时间；一键触发云端刷新内置两次确认防误触弹窗。
- **Grok + Gemini AI 语音控车**
  - 支持车控指令集合与「下个路口左转/右转」「前面第 N 个路口转向」等动态路口导航指令。
- **系统与服务监控 + 稳定性加固**
  - 实时展示全部 runit 服务及递归进程树 RSS 内存占用（默认从大到小排序，自动过滤失效软链）。
  - 网络观测与升级注意事项见下文。
- **Tailscale 内置套件**
  - 完整包集成 `tailscale` / `tailscaled`（userspace 网络 + SOCKS5/HTTP 代理）及独立 `sshd` 启动脚本，所有密钥与状态均保存在车机本地运行目录，仓库不包含任何隐私凭证。

## 隐私与安全说明

本仓库不包含任何个人凭证、API Key、MFi 证书、Tailscale 密钥/状态文件、SSH 密钥或车辆标识信息。所有运行时敏感文件（如 `voice_config.json`、`config.env`、`authorized_keys`、`tailscaled.state`、`phone-state/`、`identity/`）均已加入 `.gitignore`。

## 更新日志

详见 [CHANGELOG.md](./CHANGELOG.md)。

## 3.2.1 Wi-Fi 对照测试

保留 3.2.0 的 AllPlay 和原厂信道处理。TeslaLab 不再代理 hostapd-bridge，不执行网络服务重启或 Wi-Fi 开关操作。Supervisor 启动时只尝试一次普通卸载，限 /usr/bin/hostapd-bridge 与 /run/hostapd-bridge 同一文件且 SHA256 匹配 3.1.1 / 3.2.0 旧脚本。不会删除文件或强制卸载。

停车后升级。先查看 /run/cockpit/wifi-events.log 中 migration 字段。no-overlay 和 legacy-removed 表示未检测到对应文件挂载或已卸载旧挂载。legacy-busy、overlay-remains、unknown 和 foreign-or-unknown 需进一步核实，不能认定已恢复原厂路径。运行时日志重启会丢失，复现后先保存。

每轮约 3 秒采样，状态变化时记录 UTC 时间、接口运行状态和载波、AllPlay 唤醒标记是否在 30 秒内。优先识别 eth0 上 VLAN 21 和 22，无法识别时尝试 wlan0 和 ap0。missing 只说明找不到该接口。载波不代表 Wi-Fi 开关、关联成功或能上网。短暂断连可能漏采。单份日志约 64 KiB，保留一份轮转备份。

测试时保持路由器设置不变，分别观察冷启动、车辆休眠后唤醒、手机离开和重连。记录目标 Wi-Fi 热点连接状态、Wi-Fi 开关和 CarPlay 是否可用，并与 /tmp/allplay-tesla/rootd.log、/var/log/qtcar-connman/current 的同期记录对照。

## 3.2.2 信道观测与启动顺序

首页打开无线 CarPlay 卡片，查看原厂报告的 Wi-Fi 信道、频率和热点信道。后台启动 3 秒后首次采样，按采样开始时间每 12 秒调度，使用单调时钟且不并发，超过 24 秒未更新显示数据不足。同一对信道连续不一致满 30 秒才标注持续异信道。异信道本身无法证明冲突。信道或状态变化进入 /run/cockpit/cockpit.log，搜索 [wifi-channels]，不记录网络名称、地址或密码。日志会随服务重启清空。

运行 start_allplay.sh 时，如果 Wi-Fi 开启、热点关闭且车机报告 Wi-Fi 信道为 0，则最多等待三轮，每轮 1 秒，另计指令读取时间。读取失败直接继续。AllPlay 自身运行期间的唤醒恢复不经过此脚本。原厂保留信道决策权，未增加切信道、断开、重启或路由器修改指令。

## 3.3.3 单项维护

在车机上使用已安装目录内的命令。以下操作分别查询、重载和升级，每次只选择一个组件。可选名称为 console、music、gemini。升级参数指向同系列已验证且独立解包的 deploy 绝对路径。升级只更新应用本身，音乐网页和 Qt 插件随整包更新。

```sh
cd /home/tesla/root-cockpit
sh tl-service status console
sh tl-service reload music
sh tl-service upgrade gemini /absolute/path/to/new/deploy
```

重载和升级要求驻车。音乐桥有下载时停止维护操作。关闭的语音代理可以更新文件，保持关闭。更新前会将原文件保存至 /home/tesla/tl-backup-组件名-时间-PID，启动后检查版本与进程。失败时尝试恢复备份。release.json 的 components 在混合版本安装中标识各应用版本。

3.3.2 运行中的父进程可直接使用上述管理入口。新版父脚本启动后按应用分别循环检查子进程。在线升级不终止旧父进程，也不会重复启动一套保活进程。单项重载不执行全局安装脚本。
