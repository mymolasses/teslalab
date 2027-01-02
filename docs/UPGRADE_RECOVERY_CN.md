# 升级与恢复

## 选择入口

先停车挂入 P 挡，确认当前版本、备份、SSH 连接和剩余空间。升级时保持驻车。请从可信来源获取对应版本的轻量包，核对发布包的 SHA-256 并解压到独立目录。不要解压覆盖正在使用的目录。

3.6.4 移除了车内升级按钮和在线整包下载。使用下方管理员离线升级入口。原车 Node 可能受系统读取策略限制，即使 SSH 可用，也不一定能直接运行 Node 安装程序。不要变更安全策略或重启网络服务。

## 管理员离线升级

此入口仅用于已安装、正在运行并支持保留网络服务的版本。需要原有的管理员维护权限，车内网页不接收安装文件路径或管理员命令。先在新包的独立解压目录确认包含 `deploy/admin-upgrade.sh`，并确认同包的安装脚本明确支持以下参数。**不要用旧版安装脚本执行新参数**，旧版可能按全新安装处理。

```sh
test -f deploy/admin-upgrade.sh && grep -q -- '--offline-upgrade' deploy/install-cockpit.sh &&
  sh deploy/install-cockpit.sh --offline-upgrade
```

脚本检查至少 160 MiB 可用空间、主程序构建、清单和 P 挡，跳过未变化的文件。若出现受管理文件被改写、同名文件冲突、启动入口变化或需要替换网络二进制等情况，先排查原因，保留原文件。仅更新项目目录和控制台运行文件，控制台页面会短暂断开。不会重启守护进程或切换 SSH、Tailscale 的托管方式。更新后核对构建号、配置与实际网络连接。

切换失败时脚本尝试回退。断电或进程被强制终止后，若 `/home/tesla/.teslalab-offline/pending` 存在，请在控制台服务可用且确认无其他升级后，从同一解压目录恢复。不要手动删除锁或备份。

```sh
test -f deploy/admin-upgrade.sh && grep -q -- '--recover-offline' deploy/install-cockpit.sh &&
  sh deploy/install-cockpit.sh --recover-offline
```

离线恢复只处理未提交的管理员离线事务。遇到校验失败或无法恢复服务时请保留备份和输出，避免再次覆盖文件。

## 兼容入口（仅限允许 Node 读取安装文件的环境）

从正式版首次接入时，将候选包解压到独立目录，保留运行中的安装目录。驻车后运行解压目录里的首次接入入口。

    sh deploy/install-cockpit.sh --bootstrap-upgrade

升级协调进程监控负责文件切换的子进程。子进程被强制终止时，协调进程读取持久事务日志，恢复旧目录及运行文件。如果整机断电或协调进程也已退出，可使用同一个或更新的候选包，从其解压目录运行恢复入口。

    sh deploy/install-cockpit.sh --recover-upgrade

恢复过程保留现有 SSH 与 Tailscale 进程和状态。若恢复时车机上没有正在运行的 supervisor，恢复文件后还需通过原有受支持的入口启动控制台。

FC 加载顺序为车主的 /home/tesla/fc_payload.json、迁移得到的包内 fc_payload.json.local、包内默认配置。已存在的历史备份会保留。

首次接入时，旧 supervisor 可以继续运行。升级器会核对旧版 TeslaLab 运行脚本的内容，只迁移能确认归属的助手。第三方脚本保持原状。如无法确认旧 supervisor 将调用的脚本归属，升级会在切换前停止。

独立服务模板默认停用。首次切换托管应安排在具备备用 SSH 的维护窗口，并从平台已有、获授权的服务管理入口注册。当前验证限于本地模拟，未验证目标固件持久托管、冷启动及休眠恢复。
