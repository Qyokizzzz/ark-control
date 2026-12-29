# ASE DevKit 远程接入

## Windows 网络

| 网卡   | 索引 | IPv4 / 前缀       | IPv4 网关     | IPv4 InterfaceMetric |
| ------ | ---: | ----------------- | ------------- | -------------------: |
| WLAN   |    9 | 172.20.10.2/28    | 172.20.10.1   |                   30 |
| WLAN 2 |   22 | 192.168.101.15/24 | 192.168.101.1 |                   40 |
| Geph   |   37 | 100.64.0.1/10     | —             |                    5 |

- 经用户确认，用已有 Wi-Fi 配置将 WLAN 2 重连至 2904，并保留 Geph。
- 两条 IPv4 默认路由的 RouteMetric 均为 0。WLAN 的合计 metric 为 30，优先于 WLAN 2 的 40。Geph 继续用两条 /1 路由处理流量。
- Windows 到 192.168.101.35 选择 WLAN 2 的 192.168.101.0/24 直连路由，源地址为 192.168.101.15。该路由比 Geph 的 /1 更具体，无需新增静态路由或调整 metric。
- 网络修改前的快照位于 [network-before-20261228-002837.txt](artifacts/ShopLocal/network-before-20261228-002837.txt)。

## SSH 和 MCP 验证

- SSH 目标为 admin@192.168.101.35:22，主机名 SK-20250106MIIY。远端 SSH_CONNECTION 确认客户端源地址为 192.168.101.15。现有 id_ed25519 已通过免密认证，现有 known_hosts 条目匹配。
- 在远端执行 E:\miniconda3\python.exe E:\workspace_py\DevKitApi\tools\ping.py，退出码为 0，返回 pong 和 editor_ready=true。
- DevKitApi 的 9877 端口实测只监听远端 127.0.0.1。SSH 以 stdio 运行且禁用转发。防火墙及正式模组资产未修改。
- Codex 用户级配置新增 ase_devkit，以 SSH 启动 E:/miniconda3/python.exe -u E:/workspace_py/DevKitApi/mcp/devkit_mcp.py，指定现有 Ed25519 密钥、批处理模式和严格主机密钥校验。
- 新 Codex CLI 会话发现并调用 ase_devkit 的 devkit_ping。首次非交互调用因等待人工审批取消，使用自动审批复核后，同一只读调用完成并返回 {"id":1,"ok":true,"result":"pong","editor_ready":true}。

## 回滚

以下命令分别撤销本次的 MCP 注册和无线重连。

```powershell
codex mcp remove ase_devkit
netsh wlan disconnect interface="WLAN 2"
```

Codex 配置备份为 C:\Users\dcq\.codex\config.toml.before-ase-devkit-20261228-003042。若需恢复整份配置且无需保留备份后其他改动，可使用下列命令。

```powershell
Copy-Item -LiteralPath "$env:USERPROFILE\.codex\config.toml.before-ase-devkit-20261228-003042" -Destination "$env:USERPROFILE\.codex\config.toml" -Force
```

## 灭绝测试服启动和 DevKit 开店复测

- ASE 361.7 的崩溃栈显示 ArkShop 在引擎初始化期间触发 GetMapName。桥接初始化日志改用全局 ArkApi logger，SetMapName 在 GameMode 未创建时直接返回。ArkShop 构建成功，4 项 C++ 测试通过。
- 修复包为 [ArkShop-4.07-bridge-startup-fix.zip](artifacts/ShopLocal/ArkShop-4.07-bridge-startup-fix.zip)，SHA-256 为 124D781974FA197F79A699E95CFE37B9544DEC2E018F38C747EE4D7D3E7C37F7。只安装到 dazzle 灭绝 7803。控制台确认进程 PID 13608、RCON 已响应。
- DevKit 模组测试关卡在 BeginPlay 后等待 2 秒，再执行原有的控制器有效性和本地控制器判断。关卡蓝图编译 0 错误、0 警告并已保存。PIE 客户端实际显示了商店，服务端 PIE 无游戏视口。截图为 [PIE-Shop-Client.png](artifacts/ShopLocal/PIE-Shop-Client.png)。
- Workshop 3864907792 仍是此前上传的包。灭绝不会执行模组测试关卡的关卡蓝图，仍需验证地图无关的客户端开店入口。灭绝实际目录、筛选分页、扣款和发货尚未验证。
