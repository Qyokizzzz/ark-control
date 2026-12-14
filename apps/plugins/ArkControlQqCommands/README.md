# QQ 群指令插件

ArkControlQqCommands 是 Windows x64 的 ASE ArkApi 插件，处理游戏内领奖、查询个人 VIP 和金币、自助下线，并采集各地图角色名和部落。主机助手同步游戏指令，后台通过已接入的 QQ 机器人处理群内指令。

更新到 v1.6 后，玩家可在 QQ 群直接绑定 SteamID。各地图角色名和部落在玩家进服或信息变更时采集。

v2.0 每 3 秒在后台检查 `commands.json`，内容变化时重新解析。每 5 秒在游戏线程采集玩家和部落字段，后台线程比较变化、生成事件并写入文件。仅保留一份待处理快照。采集完整时一并更新 `ShooterGame/Saved/ArkControlQqCommands/players.json`，供没有部落桥接插件的地图复用。如果角色尚未就绪，助手可回退到 ListPlayers。

新版主机助手通过本机 RCON 直接传入回执正文和已核实的金币余额，减少游戏线程读取回执文件和查询 ArkShop 的次数。旧版助手仍可使用原有接口。聊天发送、ArkShopUI 刷新和游戏角色操作留在游戏线程。

## 安装与配置

1. 更新后台网页、API 和主机助手。停止目标地图，在「地图管理 → 服务端插件」选择「QQ 群指令插件」上传 ZIP。选中对应游戏分支和已安装 ASE ArkApi 的地图，安装后启动地图。
2. 已安装旧版整合插件时，先在该地图卸载旧版玩家防护，再安装 QQ 群指令插件。有防护需求的地图可另装新版玩家防护插件。玩家绑定、配置和领奖记录由后台保留。
3. 在「QQ 机器人」为相应机器人绑定目标群，然后选择「添加业务 → 群指令」。选择互通组或独立服，配置礼包、打卡奖励、指令和抽奖奖池。金币、恐龙和物资均可单独设为奖项，恐龙和物资依赖目标地图的恐龙与物资发放插件。
4. 「部落日志」也是机器人下的独立业务，在该业务内添加地图、部落和目标群的订阅。已配置的群指令及部落日志订阅会按原来的机器人显示。

## 指令

- 在 QQ 群 @机器人 发送 `/绑定 SteamID` 即可完成绑定。每个互通组里，一个 QQ 成员和一个 SteamID 唯一对应。后台根据玩家填入的 SteamID 建立绑定，服主可以在「用户管理」解除错绑或换号的绑定。
- 普通用户在游戏内可用 `/我的信息`、`/新手礼包`、`/打卡`、`/抽奖` 和 `/下线`，绑定后也可在 QQ 群使用。`/我的信息` 只回复 VIP 和金币余额。礼包每个 SteamID 在同一组领取一次。免费抽奖按北京时间每日零点重置。打卡可按零点重置，也可以从上次领取开始计时。游戏与群内共用领奖记录。
- 在「群指令」的管理员选项里添加已绑定玩家。管理员可用 `/查询资料 @玩家`、`/加金币 @玩家 5000`、`/加VIP @玩家 vip3 30`、`/授权 @玩家` 和 `/撤销权限 @玩家`。可以使用目标玩家的 SteamID 代替 @。查询资料显示 SteamID、角色名称、当前或最后所在地图、各地图已采集的部落、VIP 和金币余额。
- 普通用户指令和管理员指令各自支持多个别名。群名片由玩家或群管理员在 QQ 中修改。「用户管理」提供由 VIP、地图、部落和角色名组成的群名片参考。
- `/下线` 只断开执行者自己的游戏连接。掉线无法重登时，可在 QQ 群 @机器人 发送该指令。下线请求短时有效，地图重启后会丢弃旧请求。
- 游戏内 `/kill`、`/zs`、`/自杀` 共用一套自杀设置。可编辑别名和普通、手铐、诺格林控制三档价格，同时符合多个状态时按最高价收费。预填 100、10000、10000 金币。启用权限检查时使用 Permissions 的 `ImprovedCommands.Suicide` 节点。
- 收费需要 ArkShop 商店模式及已经加载的 ArkShop。指令执行失败时插件尝试退回已扣金币，退款异常会记录 SteamID 和金额。将三档都填为 0 可免费使用。

金币、VIP 和奖励使用当前互通组的商店模式和经济流水。ArkShop 发放需要有运行中的地图及可用的商店插件。可在「用户管理」核对任务与流水。已有领奖记录按 SteamID 生效。

新建配置默认读取目标地图的 ArkShop 回馈金额和玩家当前有效的 Permissions 权限组，将回馈金额乘以倍率。普通玩家使用 `Default` 组，并遵循 `StackRewards` 设置。已有的固定打卡金额会保留。独立商店可选择固定金币。

## 构建

使用 Windows x64 MSVC、CMake 3.24 或以上版本和 ASE ArkApi SDK。将 `ARKAPI_SDK` 指向含头文件及 `ArkApi.lib` 的 SDK 目录。

```powershell
cmake -S apps/plugins/ArkControlQqCommands -B .data/qq-commands-build -A x64 -DARKAPI_SDK="D:/ArkApiSDK"
cmake --build .data/qq-commands-build --config Release
cmake --install .data/qq-commands-build --config Release --prefix .data/qq-commands-package
Compress-Archive -Path .data/qq-commands-package/ArkControlQqCommands -DestinationPath ArkControlQqCommands-Windows-x64.zip
```
