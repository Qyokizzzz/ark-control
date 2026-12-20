# 恐龙与物资发放插件

## 安装

更新后台和 Windows 主机助手。在「服务端插件」上传 ZIP 时选择「恐龙与物资发放插件」和对应游戏分支。目标地图需要先安装 ASE ArkApi。升级时先停止目标地图并卸载该地图上的旧版发放插件，再安装新版并启动地图。玩家离线时会参考其最近进入且仍在运行的地图，实际发放时会重新校验。

V5 读取目标地图生效的等级上限供弹窗预览，提交时校验所选物种。白垩岩石巨人、超级机甲和灭绝泰坦通过 Dino Storage v2（`1609138312`）的灵魂球发放。选择「死神之王」可使用驯养变体。普通机甲的物种上限为 471，超级机甲固定 471 级，两种机甲均无预留升级等级。地图的驯养等级上限需要允许该等级。

V6 支持直接将成年驯养版死神之王和 R-死神之王封装进原版低温舱。发放成功时会核对玩家背包里的新舱及其中的恐龙数据，再发游戏内到货提示。后台显示「发放结果待核对」时，可在目标地图的启动日志中查找 `ArkControlDinoGrant` 的入包检查结果。

V7 支持在发放泰克跨步者时分别选择头部和身体配件，默认采集钻头和资源背包。更新后台和主机助手后，跨步者通过目标地图的 Dino Storage v2（`1609138312`）封装成灵魂球并发到玩家背包。

V8 与新版主机助手配合使用时，先由后台线程独占领取发放请求并解析文件，再由主机助手向管理后台确认任务仍然生效。确认后才允许按同一任务编号执行一次游戏操作。游戏线程复核地图规则和玩家状态，生成生物、封装、修改背包。结果由后台线程写入回执文件。连接中断时助手等待对应的回执，不重复触发发货。显示「发放结果待核对」时先在游戏内核实。旧助手和旧版插件仍可使用原同步协议。

V9 在「添加恐龙」和抽奖的恐龙奖品中支持选择性别。开关默认关闭（公），开启为母。插件只修改这次生成的生物，游戏标记为无性别时忽略选择。升级前已排队的任务和未编辑的旧奖品沿用游戏原有的性别生成规则。

V10 泰坦龙、冰岩石巨人和滑齿龙改用 Soul Traps (DS)。其他生物若被游戏拒绝装舱、序列化失败或无法创建低温舱，也会尝试用同一只生物封装灵魂球。灵魂球需要 Dino Storage v2（1609138312）。背包已满、缺少模组或灵魂球未收纳且背包数量未变时，保留玩家附近的同一只已驯服生物。一旦尝试将低温舱加入背包，结果不明时只返回待核对，不再发放灵魂球。

## 构建

在 Windows x64 上使用 MSVC 和 ASE ArkApi SDK。SDK 需要包含 `version/Core/Public` 和已编译的 `out_lib/ArkApi.lib`。将下面命令中的 SDK 路径换成本机路径。

```powershell
cmake -S apps/plugins/ArkControlDinoGrant -B .data/dino-grant-build -A x64 -DARKAPI_SDK=D:/ArkApi-SDK
cmake --build .data/dino-grant-build --config Release
cmake --install .data/dino-grant-build --config Release --prefix .data/dino-grant-package
Compress-Archive -Path .data/dino-grant-package/ArkControlDinoGrant -DestinationPath .data/ArkControlDinoGrant-Windows-x64.zip
```

低温舱字段顺序参考 [ASE ArkShop 的序列化实现](https://github.com/ArkServerApi/ASE-Plugins/blob/master/ArkShop/ArkShop/Private/ArkShop.cpp#L2274)。
