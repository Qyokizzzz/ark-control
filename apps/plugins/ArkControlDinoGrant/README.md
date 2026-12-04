# 恐龙与物资发放插件

## 安装

更新后台和 Windows 主机助手。在「服务端插件」上传 ZIP 时选择「恐龙与物资发放插件」和对应游戏分支。目标地图需要先安装 ASE ArkApi。升级时先停止目标地图并卸载该地图上的旧版发放插件，再安装新版并启动地图。玩家离线时会参考其最近进入且仍在运行的地图，实际发放时会重新校验。

V5 读取目标地图生效的等级上限供弹窗预览，提交时校验所选物种。白垩岩石巨人、超级机甲和灭绝泰坦通过 Dino Storage v2（`1609138312`）的灵魂球发放。选择「死神之王」可使用驯养变体。普通机甲的物种上限为 471，超级机甲固定 471 级，两种机甲均无预留升级等级。地图的驯养等级上限需要允许该等级。

## 构建

在 Windows x64 上使用 MSVC 和 ASE ArkApi SDK。SDK 需要包含 `version/Core/Public` 和已编译的 `out_lib/ArkApi.lib`。将下面命令中的 SDK 路径换成本机路径。

```powershell
cmake -S apps/plugins/ArkControlDinoGrant -B .data/dino-grant-build -A x64 -DARKAPI_SDK=D:/ArkApi-SDK
cmake --build .data/dino-grant-build --config Release
cmake --install .data/dino-grant-build --config Release --prefix .data/dino-grant-package
Compress-Archive -Path .data/dino-grant-package/ArkControlDinoGrant -DestinationPath .data/ArkControlDinoGrant-Windows-x64.zip
```

低温舱字段顺序参考 [ASE ArkShop 的序列化实现](https://github.com/ArkServerApi/ASE-Plugins/blob/master/ArkShop/ArkShop/Private/ArkShop.cpp#L2274)。
