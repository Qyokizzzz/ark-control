# 玩家防护与 QQ 联动

ArkControlPlayerGuard 是 Windows x64 的 ASE ArkApi 插件。拦截逻辑在游戏进程内执行。主机助手异步上传记录和处理游戏聊天指令。后台可查看异常日志、弹道分析和 QQ 绑定。

## 安装

1. 更新管理后台的 API、网页和 Windows 主机助手。
2. 在「地图管理 → 服务端插件」上传插件 ZIP，选择「反作弊与玩家联动插件」及地图正在使用的游戏分支。同一服同时使用公开分支 361 和 preaquatica 358 时，分别在对应分支上传。
3. 选择互通组和需要启用的地图。在已安装 ASE ArkApi 的地图停止后安装，随后启动地图。启动日志中有各模块的启用情况。
4. 打开「玩家防护」。可以按互通组或独立服查看日志，再按玩家 SteamID 查询。异常日志保留 30 天，弹道记录保留 3 天。

插件配置位于地图实例的 `ShooterGame/Binaries/Win64/ArkApi/Plugins/ArkControlPlayerGuard/Config.json`，修改后重启地图。各规则可以独立关闭。默认限制同一生物最多挂一枚 C4。掉落包距离上限为 450 cm，并校验视线。手铐、诺格林控制或睡眠状态会拦截换甲，正常连续换甲间隔默认为 350 ms。射速规则包括 40 ms 的通用最短间隔和可选的 `WeaponMinShotIntervalMs` 单武器覆盖项。

弹道分析记录服务端观测到的射击、命中和射速拦截，包含双方坐标、武器、命中间隔以及服务端能确认的命中部位。连续追踪和换枪后的命中标记供管理员复核。个别武器或模组只提供命中事件时，页面将显示未关联命中或部位未知。

## QQ 群联动

1. 在「QQ 机器人」绑定官方机器人和目标群。平台默认机器人和服主自己接入的机器人均可使用。
2. 服主打开「玩家防护 → QQ 联动」，选择互通组或独立服、已接入的 QQ 群、新手礼包金币、每日打卡金币和抽奖奖池。每个群对应一个游戏范围。礼包和打卡填 0 时关闭，抽奖无奖池时关闭。
3. 玩家在游戏聊天输入 `/绑定 QQ号`。游戏私聊返回一枚有效期 5 分钟的绑定码。玩家使用自己的 QQ 在对应群里 @机器人 发送 `/绑定 绑定码`。系统通过 QQ 回调的成员 OpenID 确认发送者，QQ 号作为玩家填写的资料保存。
4. 玩家绑定后可在游戏或群内发送 `/资料`、`/新手礼包`、`/打卡`、`/抽奖`。群内默认先 @机器人。新手礼包在同一互通组领取一次，打卡和免费抽奖按北京时间每天一次。游戏和 QQ 共用领奖记录。QQ 未提供昵称时，可发 `/昵称 显示名称`。
5. QQ 回调能识别群主时，群主可以发 `/授权 @玩家` 和 `/撤销授权 @玩家`。服主也可在后台授权已绑定玩家。群主和已获授权的管理员可发 `/加金币 @玩家 5000`、`/加VIP @玩家 vip3 30`，也可查询 `/资料 @玩家`。若 QQ 事件没有目标成员信息，用该玩家的 SteamID 代替 @玩家。

金币、VIP 和奖励走当前互通组的商店模式和经济流水。独立商店在任务成功时更新钱包。ArkShop 需要有运行中的地图及可用的商店插件，跨地图发放沿用共享数据库校验。查询显示最新同步快照。到账通过「用户管理」中的任务和流水核对，失败或结果未知的任务由服主核对后处理。换 QQ 时，由服主在「QQ 联动」解除原绑定，原领奖记录仍按 SteamID 生效。

## 构建

使用 Windows x64 MSVC、CMake 3.24 或以上版本和 ASE ArkApi SDK。将 `ARKAPI_SDK` 指向含头文件及 `ArkApi.lib` 的 SDK 目录。

```powershell
cmake -S apps/plugins/ArkControlPlayerGuard -B .data/player-guard-build -A x64 -DARKAPI_SDK="D:/ArkApiSDK"
cmake --build .data/player-guard-build --config Release
cmake --install .data/player-guard-build --config Release --prefix .data/player-guard-package
Compress-Archive -Path .data/player-guard-package/ArkControlPlayerGuard -DestinationPath ArkControlPlayerGuard-Windows-x64.zip
```
