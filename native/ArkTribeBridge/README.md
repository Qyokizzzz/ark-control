# ArkTribeBridge（Windows ASE）

使用与地图分支匹配的 ASE ArkApi SDK 和 Visual Studio C++ x64 工具链构建。插件使用 ArkApi 3.55 或更高版本的 `Plugin_Init` 和 `Plugin_Unload`，线程的启动、等待和回收均在 DLL 加载锁之外进行。

```powershell
cmake -S . -B build -A x64 -DARKAPI_SDK=D:/ArkApiSDK -DBUILD_TESTING=ON
cmake --build build --config Release
ctest --test-dir build -C Release --output-on-failure
cmake --install build --config Release --prefix package
```

停止地图，安装 ArkApi，并将 `package/ArkTribeBridge` 中的 DLL 和 `PluginInfo.json` 一并放入 `ShooterGame/Binaries/Win64/ArkApi/Plugins/ArkTribeBridge/`。更新时保留原有日志。使用实际地图分支做兼容性验收，确认部落归属、中文文本、玩家上下线以及重启后采集正常。

## 采集与写入

游戏线程在原生部落日志产生时复制消息、部落信息和事件时间，约每 10 秒采集一次在线玩家信息。后台线程约每秒统一编码并写入两个本地文件。插件不持有 QQ 凭据，也不连接 QQ 服务。

- 插件目录的 `events.jsonl` 按顺序追加日志。每条记录带有进程启动标识和序号，重试时保持相同的 `sourceId`。部落名暂时不可读时以部落 ID 代替。
- `ShooterGame/Saved/Logs/ArkControlPlayers.json` 保存最新玩家快照，先写临时文件再替换。字段包括采样时间、SteamID、名称和游戏观察到的 IP。使用网络代理时，该 IP 可能是网关地址。插件不获取设备标识。

磁盘故障期间，日志按原顺序重试，快照优先保留最新一份。队列最多容纳 4096 条日志，部落名与正文合计最多 4 MiB，包含正在写入的数据。达到任一上限后丢弃新日志，并在标准错误输出中报告数量。正常卸载会等待后台线程完成最后一次写入，磁盘持续不可写或游戏进程突然退出时仍可能丢失未写入的数据。

`TribeBridgeWriter` 测试覆盖磁盘失败后的重试、队列上限、中文和转义字符、快照替换、日志顺序和卸载排空。实际 358 和 361 地图的钩子兼容性需要在游戏中核验。
