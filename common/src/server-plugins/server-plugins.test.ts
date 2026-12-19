import { describe, expect, it } from 'vitest';
import {
  ARKSHOP_UI_PLUGIN_FEATURE,
  IMPROVED_COMMANDS_PLUGIN_FEATURE,
  SERVER_PLUGIN_LIBRARY_FEATURE,
  orderPluginPackages,
  pluginDependents,
  pluginEntryPoint,
  pluginKeySchema,
  pluginPlanSchema,
  requiredPlugins,
  serverPlugins,
  unsupportedPlugin,
} from './index';

describe('ImprovedCommands installation', () => {
  it('uses the uploaded plugin directory and includes its ArkShop dependencies', () => {
    const plugins = requiredPlugins(['improved-commands']);
    expect(plugins).toEqual(['arkapi', 'permissions', 'arkshop', 'improved-commands']);
    expect(serverPlugins['improved-commands']).toMatchObject({
      folder: 'ImprovedCommands',
      dll: 'ImprovedCommands.dll',
    });
    expect(
      pluginPlanSchema.safeParse({
        branch: 'public',
        items: plugins.map((pluginId) => ({ pluginId, archive: null })),
      }).success,
    ).toBe(true);
  });

  it('requires an agent that supports the new plugin independently of ArkShopUI', () => {
    const plugins = requiredPlugins(['improved-commands']);
    expect(unsupportedPlugin(plugins, [ARKSHOP_UI_PLUGIN_FEATURE])).toBe('improved-commands');
    expect(unsupportedPlugin(plugins, [IMPROVED_COMMANDS_PLUGIN_FEATURE])).toBeUndefined();
    expect(unsupportedPlugin([...plugins, 'arkshop-ui'], [IMPROVED_COMMANDS_PLUGIN_FEATURE])).toBe(
      'arkshop-ui',
    );
    expect(requiredPlugins(['arkshop'])).toEqual(['arkapi', 'arkshop']);
  });
});

describe('Plugin package library', () => {
  it('includes transitive dependents from the installed manifests when warning about removal', () => {
    expect(
      pluginDependents(
        'permissions',
        ['arkapi', 'permissions', 'arkshop', 'custom:shop-panel', 'ark-control-qq-commands'],
        { arkshop: ['arkapi', 'permissions'], 'custom:shop-panel': ['arkapi', 'arkshop'] },
      ),
    ).toEqual(['arkshop', 'custom:shop-panel']);
  });

  it('finds a custom plugin entry point inside a wrapped ZIP and preserves the folder name', () => {
    const files = [
      'release/ArkApi/Plugins/PaidShop/PaidShop.dll',
      'release/ArkApi/Plugins/PaidShop/PluginInfo.json',
      'release/ArkApi/Plugins/PaidShop/sqlite3.dll',
    ];
    const expected = {
      id: 'custom:paidshop',
      folder: 'PaidShop',
      marker: files[0],
      manifest: files[1],
    };
    expect(pluginEntryPoint(files, 'custom')).toEqual(expected);
    expect(pluginEntryPoint(files, 'custom:paidshop')).toEqual(expected);
  });

  it('maps a custom upload with the ArkShop entry point to its preset', () => {
    expect(pluginEntryPoint(['ArkShop.dll', 'PluginInfo.json'], 'custom').id).toBe('arkshop');
    expect(() => pluginEntryPoint(['x.dll', 'y.dll', 'PluginInfo.json'], 'custom')).toThrow();
    for (const key of ['custom:../path', 'custom:nul', 'custom:com1.plugins', 'custom:tool '])
      expect(pluginKeySchema.safeParse(key).success).toBe(false);
  });

  it('requires package metadata and a compatible agent for a custom plugin install', () => {
    const item = {
      pluginId: 'custom:paidshop' as const,
      archive: { id: '96b3aeae-86a5-43d8-b78a-b2e3bdf12fc7', sha256: '0'.repeat(64), size: 70 },
    };
    expect(pluginPlanSchema.safeParse({ branch: 'public', items: [item] }).success).toBe(false);
    expect(
      pluginPlanSchema.safeParse({ branch: 'public', items: [item], dependencies: ['arkapi'] })
        .success,
    ).toBe(true);
    expect(unsupportedPlugin([item.pluginId])).toBe(item.pluginId);
    expect(unsupportedPlugin([item.pluginId], [SERVER_PLUGIN_LIBRARY_FEATURE])).toBeUndefined();
  });

  it('orders selected prerequisites together and keeps missing dependencies explicit', () => {
    const packages = [
      { pluginId: 'improved-commands' },
      { pluginId: 'arkshop' },
      { pluginId: 'permissions' },
    ] as const;
    const plan = orderPluginPackages(packages, ['arkapi']);
    expect(plan.ordered.map(({ pluginId }) => pluginId)).toEqual([
      'arkshop',
      'permissions',
      'improved-commands',
    ]);
    expect(plan.dependencies).toEqual(['arkapi']);
    expect(orderPluginPackages(packages, []).missing).toEqual(['arkapi']);
    expect(
      orderPluginPackages(
        [
          { pluginId: 'custom:a', dependencies: ['custom:b'] },
          { pluginId: 'custom:b', dependencies: ['custom:a'] },
        ],
        [],
      ).circular,
    ).toBe(true);
  });
});
