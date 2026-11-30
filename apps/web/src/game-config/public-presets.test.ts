import { describe, expect, it } from 'vitest';
import { effectiveGameConfig, gameConfigSchema, iniEntries } from '@ark-control/common';
import { readGameForm, saveGameForm } from './index';
import { applyPublicGamePreset, publicGamePresets } from './public-presets';

const preset = (id: string) => publicGamePresets.find((item) => item.id === id)!;

describe('built-in game presets', () => {
  it('loads the Mesa values through the ordinary game form and replaces matching INI overrides', () => {
    const current = gameConfigSchema.parse({
      sessionName: '本服名称',
      serverPassword: 'map-only',
      modIds: ['1404697612'],
      taming: 12,
      advancedIni: {
        settings: 'XPMultiplier=50',
        game: 'LimitTurretsNum=200\nCropGrowthSpeedMultiplier=3',
      },
      extraSettingsIni:
        '[ServerSettings]\nharvestamountmultiplier=99\nTamingSpeedMultiplier=20\n; keep this note\n[SessionSettings]\nSessionName=手写服名',
      extraGameIni:
        'BabyMatureSpeedMultiplier=500\nMaxNumberOfPlayersInTribe=10\n[ModInstaller]\nModIDS=731604991',
    });
    const imported = applyPublicGamePreset(current, preset('public-mesa-4man'));
    const draft = readGameForm(imported);
    const saved = saveGameForm(current, draft.basic, draft.advanced, draft.manual);
    expect(effectiveGameConfig(saved)).toMatchObject({
      sessionName: '手写服名',
      serverPassword: 'map-only',
      modIds: ['1404697612'],
      pve: false,
      maxPlayers: 70,
      xp: 15,
      harvest: 20,
      taming: 20,
      babyMature: 65,
    });
    expect(saved).toMatchObject({ breeding: 0.02, eggHatch: 175, difficulty: 5 });
    expect(iniEntries('settings', saved.advancedIni!.settings)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'MaxPersonalTamedDinos', value: '200' }),
      ]),
    );
    expect(saved.advancedIni!.game).toContain('LimitTurretsNum=100');
    expect(saved.advancedIni!.game).toContain('MaxNumberOfPlayersInTribe=4');
    expect(saved.advancedIni!.game).toContain('SupplyCrateLootQualityMultiplier=1.3');
    expect(saved.advancedIni!.game).toContain('CropGrowthSpeedMultiplier=3');
    expect(saved.extraSettingsIni).toContain('; keep this note');
    expect(saved.extraGameIni).toContain('ModIDS=731604991');
    expect(saved.extraGameIni).not.toContain('MaxNumberOfPlayersInTribe=10');
  });

  it('loads verified Fusion settings without changing unverified rates', () => {
    const current = gameConfigSchema.parse({
      pve: true,
      harvest: 50,
      xp: 3,
      taming: 7,
      breeding: 0.2,
      eggHatch: 16,
      extraSettingsIni:
        '[ServerSettings]\nServerPVE=True\nHarvestAmountMultiplier=55\n[/Script/Engine.GameSession]\nMaxPlayers=28',
    });
    const imported = applyPublicGamePreset(current, preset('public-fusion-6man'));
    expect(effectiveGameConfig(imported)).toMatchObject({
      pve: false,
      maxPlayers: 70,
      harvest: 55,
      xp: 3,
      taming: 7,
    });
    expect(imported).toMatchObject({ breeding: 0.2, eggHatch: 16 });
    expect(imported.advancedIni!.game).toContain('MaxNumberOfPlayersInTribe=6');
    expect(gameConfigSchema.safeParse(imported).success).toBe(true);
  });
});
