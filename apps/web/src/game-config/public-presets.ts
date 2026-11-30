import { INI_SECTIONS, configuredIni, iniAddress, iniEntries, mergeIni } from '@ark-control/common';
import type { ClusterGameConfig, GameConfig, IniFile } from '@ark-control/common';
import { basicIniAddresses } from './index';

type BasicFields = Omit<ClusterGameConfig, 'advancedIni' | 'extraSettingsIni' | 'extraGameIni'>;

export interface PublicGamePreset {
  id: string;
  name: string;
  source: string;
  note: string;
  basic: Partial<BasicFields>;
  ini: Partial<Record<IniFile, string>>;
}

export const publicGamePresets: readonly PublicGamePreset[] = [
  {
    id: 'public-fusion-6man',
    name: 'Fusion 六人服 · 100x 组',
    source: 'https://store.fusionpvp.net/',
    note: '按六人 PvP 组和普通地图 70 人容量录入。公开资料未列出具体采集、经验、驯服和繁育倍率。',
    basic: { pve: false, maxPlayers: 70 },
    ini: { game: `[${INI_SECTIONS.game}]\nMaxNumberOfPlayersInTribe=6` },
  },
  {
    id: 'public-mesa-4man',
    name: 'Mesa 四人服',
    source: 'https://mesark.net/settings',
    note: '按官网 3–4 Man 组的四人配置录入。官网标注瞬驯，具体驯服倍率及模组实现细节未公布。',
    basic: {
      pve: false,
      maxPlayers: 70,
      xp: 15,
      harvest: 20,
      breeding: 0.02,
      eggHatch: 175,
      babyMature: 65,
      difficulty: 5,
    },
    ini: {
      settings: [
        `[${INI_SECTIONS.settings}]`,
        'DifficultyOffset=1',
        'MaxPersonalTamedDinos=200',
      ].join('\n'),
      game: [
        `[${INI_SECTIONS.game}]`,
        'MaxNumberOfPlayersInTribe=4',
        'bLimitTurretsInRange=True',
        'LimitTurretsNum=100',
        'SupplyCrateLootQualityMultiplier=1.3',
      ].join('\n'),
    },
  },
];

export function applyPublicGamePreset(current: GameConfig, preset: PublicGamePreset): GameConfig {
  const basicAddresses = Object.keys(preset.basic).map((key) => basicIniAddresses[key]!);
  const applyFile = (file: IniFile) => {
    const [advanced, manual] = configuredIni(current, file);
    const additions = preset.ini[file] ?? '';
    const replaced = new Set([
      ...basicAddresses
        .filter((address) => address.file === file)
        .map(({ section, key }) => iniAddress(section, key)),
      ...iniEntries(file, additions).map(({ section, key }) => iniAddress(section, key)),
    ]);
    const removeOverrides = (text: string) =>
      iniEntries(file, text).some(({ section, key }) => replaced.has(iniAddress(section, key)))
        ? mergeIni(file, { text, withoutKeys: replaced })
        : text;
    const retained = removeOverrides(advanced);
    return {
      advanced: additions ? mergeIni(file, retained, additions) : retained,
      manual: removeOverrides(manual),
    };
  };
  const settings = applyFile('settings');
  const game = applyFile('game');
  return {
    ...current,
    ...preset.basic,
    advancedIni: { settings: settings.advanced, game: game.advanced },
    extraSettingsIni: settings.manual,
    extraGameIni: game.manual,
  };
}
