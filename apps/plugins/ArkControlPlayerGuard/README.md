# 玩家防护

ArkControlPlayerGuard 是 Windows x64 的 ASE ArkApi 插件。拦截逻辑在游戏进程内执行，主机助手异步上传异常日志和弹道分析记录。

v2.4 移除了生物身上的 C4 叠加检测和限制。旧配置中的 `C4Limit` 不再生效。禁建区域改用 `APrimalStructure.PlacedStructure` 读取已放置建筑的坐标，仅记录日志。未配置区域时无需挂接该回调。

v2.3 在后台每 3 秒读取和校验主机助手同步的 `building-zones.json`。游戏线程在下一次定时回调应用最新配置。格式错误时沿用上次有效区域，文件删除后清空区域。建筑放置检查和游戏对象访问保留在游戏线程。

## 安装

1. 更新管理后台的 API、网页和 Windows 主机助手。
2. 在「地图管理 → 服务端插件」上传插件 ZIP，选择「玩家防护插件」及地图正在使用的游戏分支。同一服同时使用公开分支 361 和 preaquatica 358 时，分别在对应分支上传。
3. 选择互通组和需要启用的地图。在已安装 ASE ArkApi 的地图停止后安装，随后启动地图。启动日志中有各模块的启用情况。
4. 打开「玩家防护」。可以按互通组或独立服查看日志，再按玩家 SteamID 查询。异常日志保留 30 天，弹道记录保留 3 天。

插件在 ArkApi 确认地图就绪后挂接玩法检查。升级时，在「目标地图」卸载旧版玩家防护插件，然后上传并安装对应分支的新版。启动日志中的 `waiting for map readiness` 表示插件正在等待，`gameplay ready` 表示已完成挂接。

命中日志从已进入武器结算的事件收集。换弹、消耗等操作结束后通过游戏的弱引用检查武器状态。游戏内的 QQ 指令由 [QQ 群指令插件](../ArkControlQqCommands/README.md) 提供，可按地图单独安装。

v2.1 调整了日志队列与旧版 Visual C++ 运行库的兼容性。诊断包的 `C4Limit`、`LootProtection`、`ArmorProtection`、`FireRateControl`、`Ballistics` 默认关闭。逐项启用检查时，重启测试地图使配置生效。启用后出现崩溃时，保留对应的插件日志和游戏主机 Windows「应用程序」日志中 `Application Error` 1000 的故障模块、异常代码、故障偏移。

插件配置位于地图实例的 `ShooterGame/Binaries/Win64/ArkApi/Plugins/ArkControlPlayerGuard/Config.json`，修改后重启地图。各规则可以独立关闭。掉落包距离上限为 450 cm，并校验视线。手铐、诺格林控制或睡眠状态会拦截换甲，正常连续换甲间隔默认为 350 ms。射速规则包括 40 ms 的通用最短间隔和可选的 `WeaponMinShotIntervalMs` 单武器覆盖项。

弹道分析记录服务端观测到的射击、命中和射速拦截，包含双方坐标、武器、命中间隔以及服务端能确认的命中部位。连续追踪和换枪后的命中标记供管理员复核。个别武器或模组只提供命中事件时，页面将显示未关联命中或部位未知。

## 构建

使用 Windows x64 MSVC、CMake 3.24 或以上版本和 ASE ArkApi SDK。将 `ARKAPI_SDK` 指向含头文件及 `ArkApi.lib` 的 SDK 目录。

```powershell
cmake -S apps/plugins/ArkControlPlayerGuard -B .data/player-guard-build -A x64 -DARKAPI_SDK="D:/ArkApiSDK"
cmake --build .data/player-guard-build --config Release
cmake --install .data/player-guard-build --config Release --prefix .data/player-guard-package
Compress-Archive -Path .data/player-guard-package/ArkControlPlayerGuard -DestinationPath ArkControlPlayerGuard-Windows-x64.zip
```
