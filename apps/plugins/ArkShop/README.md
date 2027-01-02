# ArkShop 平台版（ASE Windows x64）

基于 MIT 许可的 ASE ArkShop，保留 ArkShop.dll、ArkShopUI 接口和 General、ShopItems、SellItems、Kits、Messages 结构。许可证见 LICENSE.TXT。

## 部署

1. 备份后台数据库和游戏插件配置。停止互通组全部地图，更新 ark-control API、前端及主机助手。API 启动时需要在自己的 MySQL 库中建表的权限。
2. 平台玩家表按工作区、互通组和 SteamID 隔离。旧插件余额和 VIP 不会自动导入。
3. 保留 ASE ArkApi。使用图形界面时保留 ArkShopUI 和它的客户端模组。停服后备份并替换原版 ArkShop，上传安装包时选择 Ark Shop 类型，给组内每张地图安装平台版。勿与 ArkControlShop 或原版 ArkShop 同时运行。安装后确认 ArkShop/PluginInfo.json 含 ArkControlPlatform=1。
4. 使用平台版 ArkShop 4.06 及配套主机助手，在商店管理中保存草稿并点击「发布共享配置」。升级后已有草稿也要发布一次。每个互通组共用一份已发布配置，改动草稿不会改变交易价格。旧版本地图更新前暂停按商品配置结算，后台和 QQ 调账仍可用。
5. 同一主机上的地图直接读取 `game-data/arkshop-catalogs/<发布版本 ID>/config.json`。各地图的 ArkShop/config.json 只记录版本引用，首次替换前备份到 game-data/shop-backups。已安装的 ArkShopUI 单独同步热键。运行中通过 ArkShop.Reload 重载，停服或新增地图在启动时同步。
6. 启动地图，重新登录。给测试玩家加金币并检查游戏、后台和 QQ 三处余额，购买后观察「用户管理 → 任务与流水」。停服后再调整一次，重新登录核对余额。

## VIP 价格（4.06）

发布 v7 前先更新平台、主机助手和各地图插件，重启地图。General.Permissions 按等级配置 PriceMultiplier、在线奖励 Amount 和打卡金额 CheckIn。普通玩家使用 Default，多等级取全局倍率最低的有效会员等级，同价按等级键升序。商品 Permissions 可按等级覆盖倍率，1 表示原价，省略的等级沿用全局倍率。按份四舍五入至整数金币，正价商品最低 1 金币，再乘数量。礼包、回收不打折。旧版字符串权限及 GroupId 仍保留。

## 纯金币礼包（4.07）

先更新平台，再更新 ArkShop 插件并发布配置。礼包使用 `"Points": 50000` 设置每次领取的金币，范围为 1 到 100000000 的整数。不要在礼包中使用 AddPoints 命令。Points 和 Items、Dinos、Commands 的非空内容互斥。Price 仍为购买礼包次数的单价，购买次数不直接发放金币。平台同一事务内扣除次数、入账并写流水，无需等待游戏发货。重新发布不会重置已使用次数。

## 礼包继承

General.StackKits 默认为 false。开启后，平台按 VIP1、VIP2、VIP3、VIP4、VIP5、SVIP、SSVIP、SSSVIP、GOD 的顺序允许已配置的高等级会员领取和购买低等级礼包。礼包 Permissions 保持逗号分隔的权限组字符串。Default 和自定义权限组按原规则匹配。每个礼包独立计次，切换开关不重置次数。

## 元素快递（4.05）

先更新 API、主机助手和管理前端，再更新互通组的 ArkShop。快递使用平台钱包和商店已发布目录，无需 QQCommands、Element Transfer 或客户端模组。寄出前等到游戏提示邮寄码，再离开地图。

- /寄快递 元素 100、/寄快递 碎片 10000、/寄快递 战利品 沙漠泰坦 1 按实际个数从人物背包扣除。单件快递 1～1000000 个，取件人须有足够背包空间。可寄战利品列表见群指令设置。互通组内寄件和取件的地图均需更新插件。
- 在群指令的「寄快递」区域设置每单固定金币或按比例收费。比例模式默认按已发布商店中同蓝图、单一实物、权限可购的最低单位售价乘数量的 50% 收费，整单向上取整。免费商品、组合包、蓝图成品不参与定价。按 SteamID 匹配，黑名单禁止寄出，优先于免运费白名单。名单不限制取件。
- /取快递 A7K2 凭码一次领取整件快递。同互通组内可同图或跨图，寄件人和其他玩家都能取，不会自动领取。四位英文字母数字混合码不区分大小写，任何知道码的人都能领。每个 SteamID 每分钟最多 5 次错误尝试。
- /查快递 私下查看自己在此互通组最近 10 件已寄出且待领取的快递。切勿将邮寄码发到公共聊天。
- 未扣除物品时退运费。领取前背包已满时保留快递，等回执处理后可重新领取。发生部分扣除、部分交付、宕机或回执丢失时，先核查两边背包及游戏日志，再在用户管理中核实订单。未核实前快递保持锁定，避免重复发货。确认寄件成功会开放取件，确认领取成功会永久注销该码。

## 游客商店

发布互通组的商店后，可从商店管理点击「打开公开商店」。例如 /shop-public/dazzle 可直接访问。不同工作空间有同名互通组时，请使用管理页生成的带 workspace 参数的链接。添加 steamid 参数可按 SteamID64 查看可用最低价。也可使用 ?vip=vip3、?vip=3 或 ?vip=svip 预览指定等级，两者同时出现时优先使用 steamid。预览不授予游戏内购买权限。知道玩家 SteamID 的访客也能查看该报价，购买时仍按游戏内实际账号校验。

General.resourceTypes 是由 resourceType 和 description 构成的数组。每个 ShopItems 条目的 resourceType 对应其中的一个值。旧目录缺少字段时按中文名称前缀推断，保存草稿时补齐。游客只读已发布版本。限购一份的商品会锁定数量，普通商品优先复制编号，权限商品复制专属 Key，避免权限不足时按普通价下单。

## 商品

- 4.04 需要配套 API 返回有效权限组。将相同交付内容的普通版和折扣版设为同一 GroupId，建议取普通版商品 Key。每组指定一个唯一正整数 ItemNumber，不要复用数字 Key。未设编号时按组名排序补号，目录变化可能导致补号改变。
- /shop 和 /shopfind 每组只列出当前权限内价格最低的一项。/buy 编号 数量 和 /buy 可用Key 数量 都按该项结算。登录和平台交易响应会同步权限，结算时再次校验，权限变化导致报价过期时请重新查询。
- General.ItemsPerPage 和 ShopDisplayTime 控制每页数量和显示秒数。搜索可单独设置 ShopFindLimit 和 ShopFindDisplayTime，省略则沿用列表设置。

- 恐龙商品可填 `"RandomBaseStatPoints": 69`。随机抽取物种可用的生命、耐力、氧气、食物、负重、近战之一，指定该项野生点数，余下点数在其他可用属性间分配。总点数等于等级减一。每项上限 254，不分配移速。无法满足时取消本次发货。
- 物品商品可填 `"ImprintPotion": true`，示例见 Configs/config.json。一次买一瓶，使用带独立标记的药酒物品，不与普通药酒叠放。放入已驯服生物背包使用，不要求幼年，不改变留痕归属。挂接失败时禁止交付此药。正式开服前测试幼龙、成年龙、正常药酒、存档重启后的标记和跨服携带。
- 未提供按玩家购买永久上传物品的功能，未更改地图全局过期时间。

## 数据与故障处理

- arkshop_players 使用 workspace_id、scope_id、SteamId 联合主键。scope_id 采用 cluster:组名 或 instance:地图ID。Points 为可用余额，Reserved 为购买预扣，TotalSpent 为已完成消费，Kits 保存次数，version 防止旧余额推送覆盖新余额。profile 存放其他玩家信息。
- 交易由 API 结算。游戏进程通过 ShooterGame/Saved/ArkShopPlatform 文件队列与助手交换请求、结果和回执。游戏内购买需助手和 API 在线。后台与 QQ 的平台金币结算不要求地图启动。在线玩家通过订单响应或 ArkShop.PlatformBalance 同步，上线和传服时载入快照。仅可信游戏主机可接入。
- 购买在发货前预扣，失败回执撤销预扣，出售在成功回执后入账。超过两分钟无回执或交付不确定时，由有金币写权限的管理员在「用户管理 → 任务与流水」对照玩家背包和游戏日志人工确认。结算操作不会重新发货。处理前不要清理队列文件。
- 直接同步写入的旧接口 SpendPoints、SetPoints、ChangeKitAmount 不支持。依赖这些接口的其他插件需单独适配。VIP 等级和到期时间由平台玩家表的 VIP 字段保存。平台版未验证所有第三方 UI 和模组。

## 构建与验证

从仓库根目录使用 x64 MSVC、CMake 和对应的 ASE SDK。

```powershell
cmake -S apps/plugins/ArkShop -B build/arkshop -A x64 -DARKAPI_SDK=C:/sdk/ARK-Server-API -DBUILD_TESTING=ON
cmake --build build/arkshop --config Release
ctest --test-dir build/arkshop -C Release --output-on-failure
# 更新包保留共享配置，默认附带内容为 true 的 ShopModBridge.enabled
# 删除该文件或将内容改为 false 后重启地图，即可关闭模组桥接
cmake -E chdir build/arkshop cmake -P ../../apps/plugins/ArkShop/PackageUpdate.cmake
# 下方通用安装包包含默认配置，仅供新安装使用
cmake --install build/arkshop --prefix build/arkshop/package --config Release
Compress-Archive -LiteralPath build/arkshop/package/ArkShop -DestinationPath build/arkshop/ArkShop.zip -Force
```

运行平台集成测试时将 ARKSHOP_TEST_PORT 和 ARKSHOP_TEST_PASSWORD 设为本机临时 MySQL 实例的端口和 root 密码。测试只在新生成的随机库中执行，结束后删除测试库。未设置端口时跳过 MySQL 用例。

```powershell
pnpm exec vitest run --configLoader runner platform-shop.test.ts
```
