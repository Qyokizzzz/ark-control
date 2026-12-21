# QQ 群指令插件

ArkControlQqCommands 是 Windows x64 的 ASE ArkApi 插件，处理游戏内领奖、金币翻倍和自杀指令，并采集各地图的角色名、角色 ID、等级和部落。主机助手同步游戏指令，后台通过已接入的 QQ 机器人处理群内指令。

更新到 v1.6 后，玩家可在 QQ 群直接绑定 SteamID。各地图角色名和部落在玩家进服或信息变更时采集。

v2.0 每 3 秒在后台检查 `commands.json`，内容变化时重新解析。每 5 秒在游戏线程采集玩家和部落字段，后台线程比较变化、生成事件并写入文件。仅保留一份待处理快照。采集完整时一并更新 `ShooterGame/Saved/ArkControlQqCommands/players.json`，供没有部落桥接插件的地图复用。如果角色尚未就绪，助手可回退到 ListPlayers。

主机助手通过本机 RCON 传入指令回执，向在线玩家推送平台余额。聊天消息和游戏角色操作留在游戏线程。

## 安装与配置

1. 更新后台网页、API 和主机助手。停止目标地图，在「地图管理 → 服务端插件」选择「QQ 群指令插件」上传 ZIP。选中对应游戏分支和已安装 ASE ArkApi 的地图，安装后启动地图。
2. 已安装旧版整合插件时，先在该地图卸载旧版玩家防护，再安装 QQ 群指令插件。有防护需求的地图可另装新版玩家防护插件。玩家绑定、配置和领奖记录由后台保留。
3. 在「QQ 机器人」为相应机器人绑定目标群，然后选择「添加业务 → 群指令」。选择互通组或独立服，配置礼包、打卡奖励、指令和抽奖奖池。金币、恐龙和物资均可单独设为奖项，恐龙和物资依赖目标地图的恐龙与物资发放插件。
4. 「部落日志」也是机器人下的独立业务，在该业务内添加地图、部落和目标群的订阅。已配置的群指令及部落日志订阅会按原来的机器人显示。

## 指令

- v2.3 新增玩家帮助。先更新 API 和主机助手，再更新插件。游戏内发送 `/帮助` 或 `帮助`，QQ群发送 `@机器人 帮助`，无需绑定。追加页码 1 至 4 可分别查看通用、群内、商店、快递和角色指令。帮助按互通组读取当前别名及已发布商店配置，未发布时使用默认指令。

- 设置指令时直接输入名称，可添加多个别名。QQ群中可直接发送名称，例如「打卡」。如果机器人只订阅了被提及的消息，需要先 @机器人。游戏内使用斜杠，例如「/打卡」。
- 仅限群内使用的「直连」显示本组运行中的地图服名与查询地址，无需绑定。发送「绑定 SteamID」完成绑定，服主可在用户管理解除绑定。
- 「我的信息」「下线」「转账 @玩家 金额」仅供已绑定玩家在群内使用。「下线」只断开自己的角色。转账也可指定同组玩家 SteamID。
- 「新手礼包」「打卡」「抽奖」「抢红包」「金币翻倍」可在群内或游戏使用。游戏内无需 QQ 绑定，领奖记录在两个入口共享。
- QQ 群主和群管理员可发送「查询资料 @玩家」「加金币 @玩家 5000」「加VIP @玩家 vip3 30」「发红包 总金币 份数」。查询资料也可输入 SteamID，回执与「我的信息」格式一致。资料使用当前地图或下线前地图的角色和部落信息，绑定时间按北京时间显示。
- 游戏内 `/kill`、`/zs`、`/自杀` 共用一套自杀设置。可编辑别名和普通、手铐、诺格林控制三档价格，同时符合多个状态时按最高价收费。预填 100、10000、10000 金币。启用权限检查时使用 Permissions 的 `ImprovedCommands.Suicide` 节点。
- 免费自杀在游戏内直接执行。收费时通过 Saved/ArkControlPayments 提交平台扣款。收到扣费确认后再次检查角色与价格，执行失败时通过回执申请退款。无需安装商店插件或发布商品。
- 金币和 VIP 存储在平台 arkshop_players 表。按倍率打卡使用已发布的定时奖励和平台有效 VIP 等级，普通玩家使用 Default 组。可在用户管理核对任务与流水。

## 构建

使用 Windows x64 MSVC、CMake 3.24 或以上版本和 ASE ArkApi SDK。将 `ARKAPI_SDK` 指向含头文件及 `ArkApi.lib` 的 SDK 目录。

```powershell
cmake -S apps/plugins/ArkControlQqCommands -B .data/qq-commands-build -A x64 -DARKAPI_SDK="D:/ArkApiSDK"
cmake --build .data/qq-commands-build --config Release
cmake --install .data/qq-commands-build --config Release --prefix .data/qq-commands-package
Compress-Archive -Path .data/qq-commands-package/ArkControlQqCommands -DestinationPath ArkControlQqCommands-Windows-x64.zip
```
