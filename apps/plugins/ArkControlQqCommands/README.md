# QQ 群指令插件

ArkControlQqCommands 是 Windows x64 的 ASE ArkApi 插件，处理游戏内绑定、领奖和资料查询，以及玩家上线信息。主机助手同步游戏指令，后台通过已绑定的机器人处理群内指令。

v1.3 支持游戏内直接登记 QQ 号与自助下线，并修复地图运行期间的别名同步。

## 安装与配置

1. 更新后台网页、API 和主机助手。停止目标地图，在「地图管理 → 服务端插件」选择「QQ 群指令插件」上传 ZIP。选中对应游戏分支和已安装 ASE ArkApi 的地图，安装后启动地图。
2. 已安装旧版整合插件时，先在该地图卸载旧版玩家防护，再安装 QQ 群指令插件。有防护需求的地图可另装新版玩家防护插件。玩家绑定、配置和领奖记录由后台保留。
3. 在「QQ 机器人」为相应机器人绑定目标群，然后选择「添加业务 → 群指令」。选择互通组或独立服，配置礼包、打卡奖励、指令和抽奖奖池。金币、恐龙和物资均可单独设为奖项，恐龙和物资依赖目标地图的恐龙与物资发放插件。
4. 「部落日志」也是机器人下的独立业务，在该业务内添加地图、部落和目标群的订阅。已配置的群指令及部落日志订阅会按原来的机器人显示。

## 指令

- 玩家在游戏输入 `/绑定 QQ号`，可直接使用游戏内指令。开通 QQ 群指令时，可另发 `/绑定 群`，也可在首次登记时发 `/绑定 QQ号 群`，然后在对应群 @机器人 发送游戏返回的授权码。QQ 回调使用成员 OpenID 识别发送者。已开通群指令的玩家无需再次授权。
- 绑定后可在游戏或群中发送 `/资料`、`/新手礼包`、`/打卡`、`/抽奖`。群内先 @机器人。以上是默认指令，可在「指令设置」编辑。礼包每名玩家在同一组领取一次。免费抽奖按北京时间每日零点重置。打卡可按零点重置，也可以从上次领取开始计时。游戏与群内共用领奖记录。
- QQ 回调能识别群主时，群主可以发 `/授权 @玩家` 和 `/撤销授权 @玩家`。服主也可在后台授权已绑定的玩家。群主和已授权的管理员可发 `/加金币 @玩家 5000`、`/加VIP @玩家 vip3 30`、`/资料 @玩家`。QQ 事件缺少目标成员信息时，可使用目标玩家的 SteamID。
- `/下线` 只断开执行者自己的游戏连接。掉线无法重登时，可在 QQ 群 @机器人 发送该指令。下线请求短时有效，地图重启后会丢弃旧请求。

金币、VIP 和奖励使用当前互通组的商店模式和经济流水。ArkShop 发放需要有运行中的地图及可用的商店插件。可在「用户管理」核对任务与流水。换 QQ 时，服主在「群指令」解除原绑定，已有领奖记录继续按 SteamID 生效。

新建配置默认读取目标地图的 ArkShop 回馈金额和玩家当前有效的 Permissions 权限组，将回馈金额乘以倍率。普通玩家使用 `Default` 组，并遵循 `StackRewards` 设置。已有的固定打卡金额会保留。独立商店可选择固定金币。

## 构建

使用 Windows x64 MSVC、CMake 3.24 或以上版本和 ASE ArkApi SDK。将 `ARKAPI_SDK` 指向含头文件及 `ArkApi.lib` 的 SDK 目录。

```powershell
cmake -S apps/plugins/ArkControlQqCommands -B .data/qq-commands-build -A x64 -DARKAPI_SDK="D:/ArkApiSDK"
cmake --build .data/qq-commands-build --config Release
cmake --install .data/qq-commands-build --config Release --prefix .data/qq-commands-package
Compress-Archive -Path .data/qq-commands-package/ArkControlQqCommands -DestinationPath ArkControlQqCommands-Windows-x64.zip
```
