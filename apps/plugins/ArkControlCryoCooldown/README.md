# Ark Control 低温舱冷却

适用于 Windows x64 的 ASE 专用服务端和 ASE ArkApi。插件缩短原版 `Buff_CryoCooldown_C` 和 FusionPvP Network（3787525665）子类 `Buff_CryoCooldown_Child_Fusion_C` 的剩余时间，默认上限为 60 秒。地图原有的低温舱规则决定是否给玩家施加这个状态。

在「服务端插件」上传 ZIP，插件类型选「自定义」，分支与游戏地图一致。将包安装到已停止且装有 ASE ArkApi 的地图，再启动地图。原版和 Fusion 首次缩短冷却时分别记录日志。Fusion 的默认提示为 `Applied 60 seconds to the Fusion cooldown.`。已低于上限的计时不会延长，不修改收龙枪本身的射击间隔。

同目录的 `Config.json` 中，`CooldownSeconds` 可设为 1 至 300 秒，修改后重启地图。进服分别用 Fusion 和原版低温舱放出一只恐龙，核对右下角计时，再验证倒计时中的重登和到期后的下一次放龙。

## 构建

需要 Windows x64 MSVC、CMake 与含头文件和 `ArkApi.lib` 的 ASE SDK。将示例中的 SDK 路径换成本机路径。

```powershell
cmake -S apps/plugins/ArkControlCryoCooldown -B .data/cryo-cooldown-build -A x64 -T v143 -DARKAPI_SDK=D:/ArkApi-SDK -DBUILD_TESTING=ON
cmake --build .data/cryo-cooldown-build --config Release
ctest --test-dir .data/cryo-cooldown-build -C Release --output-on-failure
cmake --install .data/cryo-cooldown-build --config Release --prefix .data/cryo-cooldown-package
Compress-Archive -Path .data/cryo-cooldown-package/ArkControlCryoCooldown -DestinationPath .data/ArkControlCryoCooldown-Windows-x64.zip
```
