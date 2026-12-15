import { z } from 'zod';
import type { ShopMode } from '@common/management';
import { DINO_GRANT_PLUGIN } from '@common/management/dino-grants';
import { PLAYER_GRANTS_FEATURE } from '@common/management/player-grants';
import { PLAYER_GUARD_FEATURE, PLAYER_GUARD_PLUGIN } from '@common/management/player-guard';
import { QQ_COMMANDS_FEATURE, QQ_COMMANDS_PLUGIN } from '@common/management/qq-player-commands';
import { MAP_PERFORMANCE_FEATURE, PERFORMANCE_PLUGIN } from '@common/performance';
import type { Command, GameBranch, PlayerScope } from '@common/types';

export const SERVER_PLUGINS_FEATURE = 'server-plugins-v1';
export const SERVER_PLUGIN_LIBRARY_FEATURE = 'server-plugin-library-v1';
export const SERVER_PLUGIN_MANAGEMENT_FEATURE = 'server-plugin-management-v2';
export const ARKSHOP_UI_PLUGIN_FEATURE = 'arkshop-ui-plugin-v1';
export const IMPROVED_COMMANDS_PLUGIN_FEATURE = 'improved-commands-plugin-v1';
export const ARKSHOP_UI_WORKSHOP_ID = '2693727499';
export const PLUGIN_ARCHIVE_LIMIT = 64 * 1024 ** 2;
export const PLUGIN_EXPANDED_LIMIT = 256 * 1024 ** 2;
export const PLUGIN_ARCHIVE_ENTRIES = 2500;
export const PLUGIN_REPORT_LIMIT = 256;
export const PLUGIN_MAP_LIMIT = 200;
export const pluginIdSchema = z.enum([
  'arkapi',
  'permissions',
  'arkshop',
  'arkshop-ui',
  'ark-control-shop',
  'improved-commands',
  DINO_GRANT_PLUGIN,
  PLAYER_GUARD_PLUGIN,
  QQ_COMMANDS_PLUGIN,
  PERFORMANCE_PLUGIN,
]);
export const pluginBranchSchema = z.enum(['public', 'preaquatica']);
export type ServerPluginId = z.infer<typeof pluginIdSchema>;

export const serverPlugins: Record<
  ServerPluginId,
  { name: string; folder: string; dll: string; officialUrl?: string }
> = {
  arkapi: {
    name: 'ASE ArkApi',
    folder: 'ArkApi',
    dll: 'version.dll',
    officialUrl: 'https://ark-server-api.com/resources/ase-server-api.32/',
  },
  permissions: {
    name: 'Permissions',
    folder: 'Permissions',
    dll: 'Permissions.dll',
    officialUrl: 'https://ark-server-api.com/resources/ase-permissions.35/',
  },
  arkshop: {
    name: 'ArkShop',
    folder: 'ArkShop',
    dll: 'ArkShop.dll',
    officialUrl: 'https://ark-server-api.com/resources/ase-arkshop.36/',
  },
  'arkshop-ui': {
    name: 'ArkShopUI',
    folder: 'ArkShopUI',
    dll: 'ArkShopUI.dll',
    officialUrl: 'https://ark-server-api.com/resources/arkshopui.28/',
  },
  'ark-control-shop': {
    name: '独立商店插件',
    folder: 'ArkControlShop',
    dll: 'ArkControlShop.dll',
  },
  [DINO_GRANT_PLUGIN]: {
    name: '恐龙与物资发放插件',
    folder: 'ArkControlDinoGrant',
    dll: 'ArkControlDinoGrant.dll',
  },
  [PLAYER_GUARD_PLUGIN]: {
    name: '玩家防护插件',
    folder: 'ArkControlPlayerGuard',
    dll: 'ArkControlPlayerGuard.dll',
  },
  [QQ_COMMANDS_PLUGIN]: {
    name: 'QQ 群指令插件',
    folder: 'ArkControlQqCommands',
    dll: 'ArkControlQqCommands.dll',
  },
  [PERFORMANCE_PLUGIN]: {
    name: '性能分析插件',
    folder: 'ArkControlPerformance',
    dll: 'ArkControlPerformance.dll',
  },
  'improved-commands': {
    name: 'ImprovedCommands',
    folder: 'ImprovedCommands',
    dll: 'ImprovedCommands.dll',
    officialUrl: 'https://github.com/ark-mod/ImprovedCommands/releases',
  },
};

export function safePluginPathPart(name: string) {
  return (
    !!name &&
    !/[<>:"/\\|?*\p{C}]|[ .]$/u.test(name) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu.test(name)
  );
}

export type PluginKey = ServerPluginId | `custom:${string}`;
const customPluginKey = z.custom<`custom:${string}`>(
  (value) =>
    typeof value === 'string' &&
    value.startsWith('custom:') &&
    value.length <= 71 &&
    value === value.toLowerCase() &&
    safePluginPathPart(value.slice(7)),
);
export const pluginKeySchema = z.union([pluginIdSchema, customPluginKey]);

export function pluginKeyFromFolder(folder: string): PluginKey | undefined {
  const name = folder.toLowerCase();
  const preset = pluginIdSchema.options.find(
    (id) => id !== 'arkapi' && serverPlugins[id].folder.toLowerCase() === name,
  );
  if (preset) return preset;
  const parsed = customPluginKey.safeParse(`custom:${name}`);
  return parsed.success ? parsed.data : undefined;
}

export function pluginName(id: PluginKey) {
  if (id.startsWith('custom:')) return id.slice(7);
  return serverPlugins[id as ServerPluginId].name;
}

const pluginFeatures: Partial<Record<PluginKey, string>> = {
  'arkshop-ui': ARKSHOP_UI_PLUGIN_FEATURE,
  'improved-commands': IMPROVED_COMMANDS_PLUGIN_FEATURE,
  [DINO_GRANT_PLUGIN]: PLAYER_GRANTS_FEATURE,
  [PLAYER_GUARD_PLUGIN]: PLAYER_GUARD_FEATURE,
  [QQ_COMMANDS_PLUGIN]: QQ_COMMANDS_FEATURE,
  [PERFORMANCE_PLUGIN]: MAP_PERFORMANCE_FEATURE,
};

export function unsupportedPlugin(ids: readonly PluginKey[], features: readonly string[] = []) {
  return ids.find((id) => {
    const feature = id.startsWith('custom:') ? SERVER_PLUGIN_LIBRARY_FEATURE : pluginFeatures[id];
    return feature !== undefined && !features.includes(feature);
  });
}

export const shopPluginIds = (mode: ShopMode): ServerPluginId[] =>
  mode !== 'independent' ? ['arkapi', 'permissions', 'arkshop'] : ['arkapi', 'ark-control-shop'];

export function requiredPlugins(selection: readonly ServerPluginId[]) {
  const ids = new Set(selection);
  if (ids.has('arkshop-ui') || ids.has('improved-commands')) ids.add('arkshop');
  if (ids.has('arkshop')) ids.add('permissions');
  if (ids.size) ids.add('arkapi');
  return pluginIdSchema.options.filter((id) => ids.has(id));
}

export function defaultPluginDependencies(id: PluginKey): PluginKey[] {
  const preset = pluginIdSchema.safeParse(id);
  return preset.success ? requiredPlugins([preset.data]).filter((item) => item !== id) : ['arkapi'];
}

export function pluginManifestDependencies(id: PluginKey, declared: unknown): PluginKey[] {
  const dependencies = new Set(defaultPluginDependencies(id));
  if (declared === undefined) return [...dependencies];
  if (!Array.isArray(declared) || declared.length > PLUGIN_REPORT_LIMIT)
    throw new Error('PluginInfo.json 中的 Dependencies 需为插件名称数组。');
  for (const name of declared) {
    const folder = typeof name === 'string' ? name.trim() : '';
    const key = folder.toLowerCase() === 'arkapi' ? 'arkapi' : pluginKeyFromFolder(folder);
    if (!key || key === id) throw new Error('PluginInfo.json 包含无效的插件依赖。');
    dependencies.add(key);
  }
  if (dependencies.size > PLUGIN_REPORT_LIMIT) throw new Error('声明了过多的插件依赖。');
  return [...dependencies];
}

type PluginEntry = { id: PluginKey; folder: string; marker: string; manifest?: string };

export function pluginEntryPoint(
  paths: readonly string[],
  selection: PluginKey | 'custom',
): PluginEntry {
  const manifests = new Map<string, string>();
  for (const path of paths) {
    const separator = path.lastIndexOf('/');
    if (path.slice(separator + 1).toLowerCase() === 'plugininfo.json')
      manifests.set(separator < 0 ? '' : path.slice(0, separator), path);
  }
  const entries: PluginEntry[] = [];
  const matchingFolders: PluginEntry[] = [];
  for (const marker of paths) {
    const separator = marker.lastIndexOf('/');
    const dll = marker.slice(separator + 1);
    if (!/\.dll$/i.test(dll)) continue;
    if (selection === 'arkapi') {
      if (dll.toLowerCase() === 'version.dll') entries.push({ id: selection, folder: '', marker });
      continue;
    }
    const parent = separator < 0 ? '' : marker.slice(0, separator);
    const manifest = manifests.get(parent);
    const stem = dll.slice(0, -4);
    const folderName = parent.slice(parent.lastIndexOf('/') + 1);
    const sameFolder = folderName.toLowerCase() === stem.toLowerCase();
    const id = pluginKeyFromFolder(stem);
    if (!manifest || !id || (selection !== 'custom' && selection !== id)) continue;
    const preset = pluginIdSchema.safeParse(id);
    const folder = preset.success
      ? serverPlugins[preset.data].folder
      : sameFolder
        ? folderName
        : stem;
    const entry = { id, folder, marker, manifest };
    entries.push(entry);
    if (sameFolder) matchingFolders.push(entry);
  }
  const candidates = matchingFolders.length ? matchingFolders : entries;
  if (candidates.length !== 1) {
    if (selection === 'arkapi') throw new Error('ASE ArkApi ZIP 应包含一份 version.dll。');
    if (selection === 'custom')
      throw new Error('ZIP 应包含一个可识别的服务端插件，DLL 需与 PluginInfo.json 放在同一目录。');
    const preset = pluginIdSchema.safeParse(selection);
    const dll = preset.success ? serverPlugins[preset.data].dll : `${pluginName(selection)}.dll`;
    throw new Error(`ZIP 应包含一份 ${dll} 和同目录的 PluginInfo.json。`);
  }
  return candidates[0]!;
}

export const pluginReportSchema = z.object({
  checkedAt: z.string().datetime(),
  pid: z.number().int().positive().nullable(),
  installed: z.array(pluginKeySchema).max(PLUGIN_REPORT_LIMIT),
  loaded: z.array(pluginKeySchema).max(PLUGIN_REPORT_LIMIT).nullable(),
  dependencies: z
    .record(
      z.string().refine((id) => pluginKeySchema.safeParse(id).success),
      z.array(pluginKeySchema).max(PLUGIN_REPORT_LIMIT),
    )
    .refine((value) => Object.keys(value).length <= PLUGIN_REPORT_LIMIT)
    .optional(),
});
export type PluginReport = z.infer<typeof pluginReportSchema>;

export function pluginDependents(
  pluginId: PluginKey,
  installed: readonly PluginKey[],
  declared: PluginReport['dependencies'] = {},
) {
  const affected = new Set<PluginKey>([pluginId]);
  for (const prerequisite of affected) {
    for (const candidate of installed) {
      const dependencies = declared[candidate] ?? defaultPluginDependencies(candidate);
      if (dependencies.includes(prerequisite)) affected.add(candidate);
    }
  }
  return installed.filter((id) => id !== pluginId && affected.has(id));
}

export const pluginArchiveSchema = z.object({
  id: z.union([z.uuid(), z.literal('builtin')]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive().max(PLUGIN_ARCHIVE_LIMIT),
});
export type PluginArchive = z.infer<typeof pluginArchiveSchema>;
export type PluginPackage = {
  id: string;
  pluginId: PluginKey;
  pluginName?: string;
  dependencies?: PluginKey[];
  branch: GameBranch;
  name: string;
  uploadedAt: string;
  archive: PluginArchive;
};

const pluginIdsSchema = z.array(pluginIdSchema).min(1).max(pluginIdSchema.options.length);
const pluginPackageTargetSchema = z.object({
  pluginId: pluginKeySchema,
  branch: pluginBranchSchema,
});
const installTargetSchema = z.object({
  scopeId: z.string().min(1).max(112),
  mapIds: z.array(z.uuid()).min(1).max(PLUGIN_MAP_LIMIT),
  idempotencyKey: z.uuid(),
});
export const pluginInstallSchema = z.union([
  installTargetSchema.extend({ package: pluginPackageTargetSchema }),
  installTargetSchema.extend({
    packages: z.array(pluginPackageTargetSchema).min(1).max(PLUGIN_REPORT_LIMIT),
  }),
  installTargetSchema.extend({ pluginIds: pluginIdsSchema }),
]);
export type PluginInstallRequest = z.infer<typeof pluginInstallSchema>;
export type PluginPackageTarget = z.infer<typeof pluginPackageTargetSchema>;

export const pluginUninstallPlanSchema = pluginPackageTargetSchema;
export type PluginUninstallPlan = PluginPackageTarget;
export const pluginUninstallSchema = z.object({
  scopeId: installTargetSchema.shape.scopeId,
  mapId: z.uuid(),
  pluginId: pluginKeySchema,
  idempotencyKey: z.uuid(),
});
export type PluginUninstallRequest = z.infer<typeof pluginUninstallSchema>;
export const pluginUninstallIdsSchema = z.array(pluginKeySchema).min(1).max(PLUGIN_REPORT_LIMIT);

export const pluginBatchUninstallSchema = z.object({
  scopeId: installTargetSchema.shape.scopeId.optional(),
  idempotencyKey: z.uuid(),
  stopFirst: z.boolean().default(false),
  targets: z
    .array(
      z.object({
        mapId: z.uuid(),
        pluginIds: pluginUninstallIdsSchema,
      }),
    )
    .min(1)
    .max(PLUGIN_MAP_LIMIT)
    .refine(
      (targets) => new Set(targets.map(({ mapId }) => mapId)).size === targets.length,
      '每张目标地图只能提交一次。',
    ),
});
export type PluginBatchUninstallRequest = z.infer<typeof pluginBatchUninstallSchema>;
export type PluginUninstallTarget = PluginBatchUninstallRequest['targets'][number];

export interface PluginUninstallAvailability {
  installed: PluginKey[] | null;
  blocked: string | null;
  needsStop: boolean;
  canStop: boolean;
}

export function planPluginUninstall(
  availability: PluginUninstallAvailability,
  pluginIds: PluginKey[],
  stopFirst: boolean,
) {
  const remaining = pluginIds.filter((id) => availability.installed?.includes(id) ?? true);
  const blocked = !remaining.length
    ? null
    : (availability.blocked ??
      (!availability.installed
        ? '等待主机助手检测插件状态'
        : availability.needsStop && !stopFirst
          ? '请先停止地图'
          : availability.needsStop && !availability.canStop
            ? '没有此地图的停服权限'
            : null));
  return { remaining, blocked, stop: remaining.length > 0 && !blocked && availability.needsStop };
}

export type PluginUninstallItemStatus =
  'queued' | 'running' | 'removed' | 'skipped' | 'blocked' | 'failed';

export interface PluginBatchUninstallResult {
  id: string;
  scopeId?: string;
  maps: {
    id: string;
    name: string;
    stop: Pick<Command, 'status' | 'progress' | 'error'> | null;
    plugins: { pluginId: PluginKey; status: PluginUninstallItemStatus; message?: string }[];
  }[];
}

type PackageWithDependencies = Pick<PluginPackage, 'pluginId' | 'dependencies'>;
export function orderPluginPackages<T extends PackageWithDependencies>(
  packages: readonly T[],
  installed: readonly PluginKey[],
) {
  const pending = new Map(
    packages.map((item) => [
      item.pluginId,
      { item, requirements: item.dependencies ?? defaultPluginDependencies(item.pluginId) },
    ]),
  );
  const dependencies = [
    ...new Set(
      [...pending.values()].flatMap(({ requirements }) =>
        requirements.filter((id) => !pending.has(id)),
      ),
    ),
  ];
  const available = new Set(installed.filter((id) => !pending.has(id)));
  const missing = dependencies.filter((id) => !available.has(id));
  const ordered: T[] = [];
  if (missing.length) return { ordered, dependencies, missing, circular: false };
  while (pending.size) {
    const next = [...pending.values()].find(({ requirements }) =>
      requirements.every((id) => available.has(id)),
    );
    if (!next) break;
    ordered.push(next.item);
    pending.delete(next.item.pluginId);
    available.add(next.item.pluginId);
  }
  return { ordered, dependencies, missing, circular: pending.size > 0 };
}

export const pluginPlanSchema = z
  .object({
    branch: pluginBranchSchema,
    dependencies: z.array(pluginKeySchema).max(PLUGIN_REPORT_LIMIT).optional(),
    items: z
      .array(z.object({ pluginId: pluginKeySchema, archive: pluginArchiveSchema.nullable() }))
      .min(1)
      .max(PLUGIN_REPORT_LIMIT),
  })
  .refine(
    ({ items, dependencies }) => {
      const ids = new Set(items.map(({ pluginId }) => pluginId));
      if (ids.size !== items.length) return false;
      return dependencies === undefined
        ? items.length <= pluginIdSchema.options.length &&
            items.every(({ pluginId }) => pluginIdSchema.safeParse(pluginId).success)
        : items.every(({ archive }) => archive != null) && dependencies.every((id) => !ids.has(id));
    },
    { message: '插件安装计划无效。' },
  );
export type PluginPlan = z.infer<typeof pluginPlanSchema>;

export interface PluginMap {
  id: string;
  scopeId: string;
  name: string;
  hostName: string;
  branch: GameBranch;
  running: boolean;
  startupError?: string | null;
  improvedCommandsError?: string;
  blocked: string | null;
  arkShopUiSupported?: boolean;
  improvedCommandsSupported?: boolean;
  pluginLibrarySupported?: boolean;
  pluginManagementSupported?: boolean;
  uninstall?: PluginUninstallAvailability;
  report: PluginReport | null;
  task:
    | (Pick<Command, 'id' | 'status' | 'progress' | 'error' | 'createdAt'> & {
        kind?: 'install-plugins' | 'uninstall-plugin';
      })
    | null;
}

export interface ServerPluginsView {
  scopes: (PlayerScope & { mode: ShopMode })[];
  maps: PluginMap[];
  packages: Omit<PluginPackage, 'id' | 'archive'>[];
  builtinShop: boolean;
  canUpload: boolean;
}
