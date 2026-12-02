# ARK Server API: Improved Commands (Plugin)

## Ark Control 版

此目录基于 [ImprovedCommands 761307b](https://github.com/ark-mod/ImprovedCommands/tree/761307b6f6df416ee19919fd905c236b184b5715)。运行环境为 Windows x64 的 ASE 专用服务端，目标地图需已安装 ASE ArkApi 3.55 或以上、Permissions 和 ArkShop。

### 自杀指令与收费

在 `Configs/Config.json` 的 `Commands.Suicide_Chat` 下配置。安装包中的 `Config.json` 位于 `ImprovedCommands` 插件目录中。

```json
{
  "Command": ["/kill", "/zs", "/自杀"],
  "Enabled": true,
  "Permissions": false,
  "Prices": {
    "Normal": 1,
    "Handcuffed": 1000,
    "NoglinControlled": 1000
  }
}
```

`Command` 也可沿用单个字符串。三个价格使用金币，允许为 0。手铐与诺格林状态同时生效时取较高价。保留旧配置且省略 `Prices` 时，指令免费。如启用 `Permissions`，所有别名共用 `ImprovedCommands.Suicide` 权限。

插件按角色装备的手铐和诺格林施加的状态计价，以指令发送者的 SteamID 从 ArkShop 扣款。角色死亡失败时退回本次金币。ArkShop 退款失败时，插件在日志记录 SteamID 和金额，供服主核对。如果商店已配置可直接执行 `Suicide` 的命令商品，需要下架该商品才能统一适用状态价格。

### 从源码编译

使用 Windows x64 MSVC 和 CMake。以下命令会生成供游戏主机安装的 `ImprovedCommands` 目录。

- `ARKAPI_SDK` 指向 [ASE ArkApi SDK](https://github.com/ServersHub/Framework-ArkServerApi/tree/d9d1497a540d7edf33d573edffe7656404a09682)。
- `ARKPLUGINLIBRARY_SOURCE` 指向 [ArkPluginLibrary](https://github.com/ark-mod/ArkPluginLibrary/tree/91cd8eb2cf820e692d35aa6483b1a255472ca531)。
- `ASE_PLUGINS_SOURCE` 指向含 ArkShop 和 Permissions 头文件及导入库的 [ASE 插件仓库](https://github.com/Michidu/Ark-Server-Plugins/tree/65ada1d42ac1d8ef0340ea1d2368ef232edf8292)。

```powershell
cmake -S apps/plugins/ImprovedCommands -B apps/plugins/ImprovedCommands/build -A x64 -T v143 -DARKAPI_SDK=C:/deps/Framework-ArkServerApi -DARKPLUGINLIBRARY_SOURCE=C:/deps/ArkPluginLibrary -DASE_PLUGINS_SOURCE=C:/deps/Ark-Server-Plugins
cmake --build apps/plugins/ImprovedCommands/build --config Release
cmake --install apps/plugins/ImprovedCommands/build --config Release --prefix apps/plugins/ImprovedCommands/build/package
```

将生成的 `ImprovedCommands` 目录放入目标地图实际运行目录下的 `ShooterGame\Binaries\Win64\ArkApi\Plugins`。配置改好后重启地图。

## Upstream documentation

## Contributions

This plugin needs a new primary maintainer. If anyone wants to volunteer just let me know.

## Introduction

Adds additional commands to ARK Survival Evolved servers using ARK Server API.

### Chat
* **/MyDinoStats**: Prints the base levels, and optionally base stats, of an owned and tamed dino in-front of the player.
* **/DestroyMyDino**: Deletes the owned and tamed dino in-front of the player from the ARK.
* **/Suicide**: Kill your own character (to get unstuck etc.)

### Rcon and Console
* **DinoId**: Get the dino IDs for the targeted dino (console only).

* **DoRespec `<steam id>`**: Force respec (mindwipe) of a character.
Example: `DoRespec 12345678912345678`

* **DoRespecDino `[<dino_id1> <dino_id2>]`**: Force respec of a tamed dino.
  * **`DoRespecDino  123456789 123456789`**: Respec the given tamed dino.

  * **`DoRespecDino`**: Respec the targeted tamed dino (console only).

* **DestroyAllStructuresForTeamId `<team id>`**: Destroys all structures owned by a player or team.
Example: `DestroyAllStructuresForTeamId 123456789`

* **DestroyStructuresForTeamIdAtPosition `<team id>` `<x>` `<y>` `<radius>` `<rafts>`**: Destroys all structures owned by a player or team within a given range from a position (optionally including rafts).
Example: `DestroyStructuresForTeamIdAtPosition 1234567890 85000.0 275000.0 1000 1`

* **DestroyDinosForTeamId `<team id>`**: Destroys all tamed dinos owned by a player or team.
Example: `DestroyDinosForTeamId 123456789`

* **DroppedEggs `<action>`**: List or destroy fertilized eggs on the map.
  * **`DroppedEggs  list`**: List eggs.

  * **`DroppedEggs  destroy_spoiled`**: Destroy spoiled eggs.

  * **`DroppedEggs  destroy_spoiled_including_dropped_by_player`**: Destroy spoiled eggs, even ones that have been dropped by a player.

  * **`DroppedEggs  destroy_all`**: Destroy all eggs.

  * **`DroppedEggs  destroy_all_including_dropped_by_player`**: Destroy all eggs, even ones that have been dropped by a player.

* **FeedDinosForTeamId `<team id>`**: Feed all dinos owned by a player or team.
Example: `FeedDinosForTeamId 123456789`

* **ImprintOn `[<steam id>]`**: Imprint yourself or another player on the targeted tamed dino.
  * **`ImprintOn`**: Imprint on yourself.

  * **`ImprintOn 12345678912345678`**: Imprint on another player.

* **NextImprint `[reroll [pet, food, walk]]`**: Immediately unlock the next imprint on the targeted tamed baby dino.
  * **`NextImprint`**: Unlock next imprint.

  * **`NextImprint reroll`**: Reroll the current imprint and unlock it immediately.
  
  * **`NextImprint reroll food`**: Reroll the current imprint as feed kibble and unlock it immediately.


##  Installation

1. Install ARK Server API (http://arkserverapi.com).
2. Download and extract ImprovedCommands into `ShooterGame\Binaries\Win64\ArkApi\Plugins`.
3. Optionally configure the plugin in `config.json`.

##  Configuration

In the configuration file `config.json` you may do the following
* Enable/disable individual commands.
* Change the name of individual commands.
* Enable/disable the ARK Server API permission system for individual chat commands.

#### DroppedEggs configuration
* ClassNames: Type(s) of dropped eggs the command will consider.

#### DestroyMyDino configuration
* Method: The method used when destroying a creature ("destroy" or "suicide").

#### MyDinoStats configuration
* BaseStats
  * Show: Enable/disable calculation and output of base stats (in addition to base levels).
  * ImprintCalc: Imprinting quality used in calculation ("none" => 0%, "current" => from dino, "best" => 100%)
  * TamingEfficiencyCalc: Taming Efficiency used in calculation ("current" => from dino, "best" => 100%)


## Acknowledgements

This plugin is based on Michidu's work on Ark-Server-Plugins and ARK Server API. The basic plumbing code is copied directly from those plugins.

## Links

ARK Server API (http://arkserverapi.com)

ARK Server API [GitHub] (https://github.com/Michidu/ARK-Server-Beyond-API)

Ark-Server-Plugins [GitHub] (https://github.com/Michidu/Ark-Server-Plugins)
