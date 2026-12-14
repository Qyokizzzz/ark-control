# ASE 地图性能分析

适用于 Windows x64 的《方舟：生存进化》专用服务器。插件通过 ASE ArkApi 的世界 Tick 回调观测一张地图的帧间隔和 CPU 时间。它不会启动镜像地图、修改存档、转移游戏计算或设置 CPU 亲和性。

## 安装和验证

1. 部署同一版本的管理 API 和前端。更新游戏主机上的主机助手，启动后应上报 `map-performance-v1`。旧助手请按更新包内的 README 备份并替换 `agent` 目录和启动脚本，保留 `game-data`、接入配置和 `runtime`。
2. 先停一张测试地图。在「地图管理 → 服务端插件 → 上传插件包」选择「性能分析插件」和对应的游戏分支，上传基础版 ZIP，在该地图安装。依赖为 ASE ArkApi（清单声明最低 3.55），无需客户端模组、额外端口或数据库迁移。
3. 启动地图，确认「服务端插件」中 DLL 已加载。看到地图运行后等两三个心跳，在「性能监控」选择该地图，或从地图详情直接进入。确认接收时间持续更新，PID 与地图一致。
4. 如无数据，检查本次启动的 ArkApi 日志和 `ArkControlProcess.log` 中的 `[ArkControlPerformance]`，以及实例目录中 `ShooterGame/Binaries/Win64/ArkApi/Plugins/ArkControlPerformance/metrics.json` 的更新时间。主机助手只读取当前进程的有效文件。停服、切换进程、主机离线或样本过期时不应继续显示实时帧率。

基础版和 Diagnostic 诊断版共用插件名和安装目录，每张地图选其一。诊断版会给三个游戏函数增加计时，依赖游戏版本和对应符号，建议仅在备份过的测试地图短时使用。切换版本时先停图，在目标地图上卸载性能分析插件，再上传另一版 ZIP 并重新安装。仅更换列表里的安装包仍会触发同名 DLL 保护。出现异常时停图卸载该插件，再以原配置启动。避免运行时热替换 DLL。

## 怎样判断单张地图的瓶颈

固定同一张地图、相同模组及服务器帧率上限，分别记录空服、玩家集中在大型基地、离开基地和正常存档时的结果。先看帧率是否低于目标，再对照同一段的主线程和进程 CPU。

- 以一个逻辑核为 100%。主线程接近 100%，且帧率持续低于目标时，优先检查游戏线程负载。进程 CPU 为 170% 表示全部线程平均用了约 1.7 个逻辑核的 CPU 时间，包含主线程。整机 CPU 很低时仍可能有单线程瓶颈。
- P95 帧间隔表示约 95% 的帧间隔不超过该值。目标 30 FPS 时，平均每帧预算约 33.3 ms。间隔包含限帧等待、调度、阻塞等时间。主线程每帧 CPU 时间用本段线程 CPU 总时间除以帧数，属于均值。
- 每段约 5 秒。间隔达到 100 ms 记为慢帧。图表下方汇总可用样本中主线程平均占用达到 90% 的采样段时长占比。缺失的读数不计入分母。最慢帧所在段的 CPU 数值是整段平均值。
- 诊断版记录 `AShooterGameMode.Tick`、`AShooterGameState.Tick` 和 `AShooterGameMode.SaveWorld` 在游戏线程的调用次数、累计墙钟耗时和最长单次耗时。缺少符号的项目不会显示。函数可能嵌套，不能相加推断整帧开销。存档耗时只包括该函数内的时间。慢帧与存档出现在同一采样段只提供排查线索，无法单凭它判定因果或分解 AI、物理、建筑、每个模组的耗时。

## 数据路径

游戏线程在采样边界计算统计值，把最近 6 段的快照交给 Windows 线程池原子替换写入。写入忙时跳过本次发布。主机助手随原有心跳上报，单份文件限制 16 KiB，损坏的样本不阻断地图管理。管理 API 按工作空间、主机、地图和本次启动区分样本，按时间去重。查询 `GET /api/performance/:id` 需要目标地图的 `maps.read` 权限，返回授权地图的最新值和所选地图的历史。

前端约每 6 秒刷新。当前样本有效期 20 秒，时间轴使用游戏主机的采样时间，显示为北京时间。每个 API 进程在内存中最多保留 512 张地图、每图最近 15 分钟且不超过 180 段的数据。API 重启会清空内存，下一次心跳可补回插件保留的最近几段。多进程部署不共享这段历史。

## 本地构建

在仓库根目录使用 Windows x64 MSVC、CMake 3.24+ 及 ASE ArkApi SDK。SDK 需要包含头文件和 x64 的 ArkApi.lib。以下为 PowerShell 命令，设置 `ARKAPI_SDK` 为 SDK 根目录。

```powershell
$build = 'build/ark-performance'
cmake -S apps/plugins/ArkControlPerformance -B $build -A x64 "-DARKAPI_SDK=$env:ARKAPI_SDK" -DARK_PERFORMANCE_DIAGNOSTIC=OFF -DBUILD_TESTING=ON
cmake --build $build --config Release -- /m:1 /nodeReuse:false
ctest --test-dir $build -C Release --output-on-failure
cmake --install $build --prefix "$build/install" --config Release
Compress-Archive -LiteralPath "$build/install/ArkControlPerformance" -DestinationPath "$build/ArkControlPerformance.zip" -Force
```

诊断版使用独立的构建目录，并传入 `-DARK_PERFORMANCE_DIAGNOSTIC=ON`。原生测试覆盖帧间隔、CPU 计时、卡顿和 JSON 快照读写，不会启动真实游戏。上线前用实际游戏分支验证启动、进服、存档、重启和卸载。
