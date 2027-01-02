import { lstat, readFile, readdir, realpath, unlink } from 'node:fs/promises';
import { relative } from 'node:path';
import { platformReceiptSchema, platformRequestSchema } from '@ark-control/common';
import type { AgentInstance } from '@ark-control/common';
import { AgentRequestError } from '@/client';
import type { AgentClient } from '@/client';
import { atomicJson, inside } from '@/files';
import { pluginDirectory } from './shop';

const filename = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(request|reply|receipt)\.json$/;
const review =
  /^\d{13}\.([a-f0-9-]{36})\.intent\.(interrupted|exception|journal|item|stack|class)\.review\.json$/;
const localSale = /^\d{13}\.([a-f0-9-]{36})\.sale\.json$/;

async function fileInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function remove(path: string) {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
}

async function readRecord(path: string, size: number) {
  if (size > 4096) return null;
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT')
      return null;
    throw error;
  }
}

export async function checkPlatformShop(root: string, instance: AgentInstance) {
  const folder = pluginDirectory(root, instance.id, 'ArkShop');
  const manifest = inside(folder, 'PluginInfo.json');
  const info = await fileInfo(manifest);
  const metadata = info?.isFile() ? await readRecord(manifest, info.size) : null;
  const platform =
    metadata !== null &&
    typeof metadata === 'object' &&
    'ArkControlPlatform' in metadata &&
    metadata.ArkControlPlatform === 1;
  if (!platform || !(await fileInfo(inside(folder, 'ArkShop.dll')))?.isFile())
    throw new Error(
      '平台账本需要平台版 ArkShop.dll 和配套 PluginInfo.json，请在服务端插件中安装。',
    );
  if (
    platform &&
    instance.platformPublication &&
    (!('Version' in metadata) || !(Number(metadata.Version) >= 4.03))
  )
    throw new Error('共享商店配置需要平台版 ArkShop 4.03 或更高版本。');
  return 'Version' in metadata ? Number(metadata.Version) : 0;
}
export class PlatformBridge {
  private busy = false;
  private lastError = '';

  constructor(
    private readonly root: string,
    private readonly client: Pick<AgentClient, 'request'>,
  ) {}

  async cycle(instances: Pick<AgentInstance, 'id'>[]) {
    if (this.busy) return;
    this.busy = true;
    try {
      const errors = new Set<string>();
      // Each map owns its files. A blocked map does not delay the other maps indefinitely.
      for (let offset = 0; offset < instances.length; offset += 4) {
        const results = await Promise.allSettled(
          instances
            .slice(offset, offset + 4)
            .flatMap((instance) => [
              this.sync(instance.id, 'ArkShopPlatform'),
              this.sync(instance.id, 'ArkControlPayments'),
            ]),
        );
        for (const result of results)
          if (result.status === 'rejected') {
            const error = result.reason;
            errors.add(
              error instanceof AgentRequestError ? error.message : '读取或写入游戏桥接队列失败。',
            );
          }
      }
      const message = [...errors].join('\n');
      if (message && this.lastError !== message) console.error('商店队列', message);
      this.lastError = message;
    } finally {
      this.busy = false;
    }
  }

  private async sync(instanceId: string, folder: 'ArkShopPlatform' | 'ArkControlPayments') {
    const directory = inside(this.root, 'instances', instanceId, 'ShooterGame', 'Saved', folder);
    if (
      !(await fileInfo(directory))?.isDirectory() ||
      relative(directory, await realpath(directory))
    )
      return;
    const files = (await readdir(directory, { withFileTypes: true })).filter(
      (file) =>
        file.isFile() &&
        (filename.test(file.name) || localSale.test(file.name) || review.test(file.name)),
    );
    const endpoint = '/management/platform/' + instanceId;
    const sales = files
      .map((file) => file.name)
      .filter((name) => localSale.test(name))
      .sort();
    for (const name of sales.slice(0, 30)) {
      const path = inside(directory, name);
      const info = await fileInfo(path);
      if (!info?.isFile()) continue;
      const result = platformRequestSchema.safeParse(await readRecord(path, info.size));
      if (
        !result.success ||
        !['delivered-buy', 'delivered-sell', 'delivered-kit'].includes(result.data.kind) ||
        result.data.id !== localSale.exec(name)?.[1]
      )
        throw new Error('无效的已发货订单');
      const reply = await this.client.request<{ ok: boolean; version: number; balance: number }>(
        endpoint + '/request',
        result.data,
      );
      if (!reply.ok || !Number.isSafeInteger(reply.version) || !Number.isSafeInteger(reply.balance))
        throw new Error('已发货订单对账失败');
      await atomicJson(inside(directory, result.data.id + '.settled.json'), reply);
      await remove(path);
    }
    for (const file of files.filter(({ name }) => name.endsWith('.receipt.json')).slice(0, 30)) {
      const path = inside(directory, file.name);
      const info = await fileInfo(path);
      if (!info?.isFile()) continue;
      const receipt = platformReceiptSchema.safeParse(await readRecord(path, info.size));
      if (receipt.success && file.name === `${receipt.data.id}.receipt.json`) {
        await this.client.request(`${endpoint}/receipt`, receipt.data).catch((error: unknown) => {
          if (error instanceof AgentRequestError && error.code === 'SHOP_ORDER_NOT_FOUND') return;
          throw error;
        });
      }
      await remove(path);
    }
    for (const file of files.filter(({ name }) => name.endsWith('.request.json')).slice(0, 30)) {
      const path = inside(directory, file.name);
      const info = await fileInfo(path);
      if (!info?.isFile()) continue;
      const request = platformRequestSchema.safeParse(await readRecord(path, info.size));
      if (request.success && file.name === `${request.data.id}.request.json`) {
        if (request.data.kind === 'restricted-attempt') {
          await this.client.request(endpoint + '/request', request.data);
          await remove(path);
          continue;
        }
        if (
          folder === 'ArkShopPlatform' &&
          ['login', 'buy', 'kit', 'sell'].includes(request.data.kind)
        ) {
          request.data.supportsLocalSales = true;
          request.data.supportsLocalServices = true;
        }
        const reply = await this.client
          .request<unknown>(endpoint + '/request', request.data)
          .catch((error: unknown) => {
            if (error instanceof AgentRequestError && error.code === 'PLATFORM_SHOP_REJECTED')
              return { ok: false, message: error.message };
            throw error;
          });
        await atomicJson(inside(directory, `${request.data.id}.reply.json`), reply);
      }
      await remove(path);
    }
    if (folder === 'ArkShopPlatform') {
      for (const file of files.filter((f) => review.test(f.name)).slice(0, 30)) {
        const match = review.exec(file.name)!;
        const path = inside(directory, file.name);
        const info = await fileInfo(path);
        if (!info?.isFile()) continue;
        const order = platformRequestSchema.safeParse(await readRecord(path, info.size));
        if (
          !order.success ||
          order.data.id !== match[1] ||
          !order.data.kind.startsWith('delivered-')
        )
          continue;
        const response = await this.client.request<{ ok: boolean }>(endpoint + '/review', {
          order: order.data,
          error: match[2],
        });
        if (response.ok) await remove(path);
      }
    }
    for (const file of files.filter(({ name }) => name.endsWith('.reply.json'))) {
      const path = inside(directory, file.name);
      const info = await fileInfo(path);
      if (info?.isFile() && Date.now() - info.mtimeMs > 5 * 60_000) await remove(path);
    }
  }
}
