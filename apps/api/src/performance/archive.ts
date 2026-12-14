import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  appendFile,
  rename,
  writeFile,
  readdir,
  unlink,
  rmdir,
  open,
} from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { eventTags, stallLevels } from '@ark-control/common';
import type {
  PerformanceSample,
  PerformanceReplay,
  StallEvent,
  StallPage,
} from '@ark-control/common';
import { aggregate, at, eventFor, localDate } from './rollup';

const hourMs = 3600_000;
const ownFile = /^[0-9a-f]{64}\.jsonl$/;
const filename = (key: string) => createHash('sha256').update(key).digest('hex') + '.jsonl';
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
async function directory(path: string) {
  return readdir(path, { withFileTypes: true }).catch((error) => {
    if (missing(error)) return [];
    throw error;
  });
}
async function* lines<T>(path: string) {
  const stream = createReadStream(path, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      try {
        yield JSON.parse(line) as T;
      } catch {
        // Ignore an interrupted final line without losing earlier samples.
      }
    }
  } catch (error) {
    if (!missing(error)) throw error;
  } finally {
    stream.destroy();
  }
}
async function readSamples(path: string) {
  const unique = new Map<string, PerformanceSample>();
  for await (const row of lines<PerformanceSample>(path)) {
    if (row?.version !== 1 || !Number.isFinite(at(row)) || !(row.windowMs > 0)) {
      continue;
    }
    const id = row.pid + '/' + row.sampledAtMs;
    if (!unique.has(id)) unique.set(id, row);
  }
  return [...unique.values()].sort((a, b) => at(a) - at(b));
}

export interface EventSearch {
  day: string;
  tag?: string;
  level?: string;
  q?: string;
  page: number;
}
export class PerformanceArchive {
  private tail = Promise.resolve();
  private pending = 0;
  private timer?: NodeJS.Timeout;
  private cleanup?: Promise<void>;
  private lastError = 0;
  private readonly opened = new Set<string>();
  constructor(private readonly root: string) {}
  get warning() {
    return Date.now() - this.lastError < 3600_000;
  }
  private failed(error: unknown) {
    if (!this.warning) console.error('Performance archive', error);
    this.lastError = Date.now();
  }
  start() {
    const run = () => {
      this.cleanup ??= this.rotate()
        .catch((error) => this.failed(error))
        .finally(() => {
          this.cleanup = undefined;
        });
    };
    run();
    this.timer = setInterval(run, hourMs);
    this.timer.unref();
  }
  async close() {
    clearInterval(this.timer);
    await Promise.all([this.tail, this.cleanup]);
  }
  private async append(dir: string, file: string, data: unknown) {
    const path = join(dir, file);
    const first = !this.opened.has(path);
    let prefix = '';
    if (first) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const handle = await open(path, 'a+', 0o600);
      try {
        const { size } = await handle.stat();
        const byte = Buffer.alloc(1);
        if (size && (await handle.read(byte, 0, 1, size - 1)).bytesRead && byte[0] !== 10)
          prefix = '\n';
      } finally {
        await handle.close();
      }
    }
    try {
      await appendFile(path, prefix + JSON.stringify(data) + '\n', { mode: 0o600 });
    } catch (error) {
      this.opened.delete(path);
      throw error;
    }
    if (this.opened.size >= 4096) this.opened.clear();
    this.opened.add(path);
  }
  write(key: string, sample: PerformanceSample) {
    if (this.pending >= 4096) {
      this.failed(new Error('Performance archive queue full'));
      return;
    }
    this.pending++;
    this.tail = this.tail
      .then(async () => {
        const stamp = at(sample);
        const file = filename(key);
        const event = eventFor(key, sample);
        if (event)
          await this.append(join(this.root, 'events', localDate(stamp)), file, {
            ...event,
            isoTime: new Date(stamp).toISOString(),
            labels: event.tags.map((tag) => eventTags[tag]),
            mapId: key.split('/').at(-1),
          });
        await this.append(join(this.root, '5s', String(Math.floor(stamp / hourMs))), file, sample);
      })
      .catch((error) => this.failed(error))
      .finally(() => {
        this.pending--;
      });
  }
  async replay(key: string, hour: number): Promise<PerformanceReplay> {
    const file = filename(key);
    for (const resolutionSeconds of [5, 60, 300]) {
      const history = await readSamples(
        join(this.root, resolutionSeconds + 's', String(hour), file),
      );
      if (history.length) return { history, resolutionSeconds };
    }
    return { history: [], resolutionSeconds: 5 };
  }
  async events(key: string, query: EventSearch): Promise<StallPage> {
    const q = query.q?.trim().toLowerCase() ?? '';
    const day = /^s-(\d{4})(\d{2})(\d{2})-/.exec(q)?.slice(1).join('-') ?? query.day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Invalid archive date');
    const ids = new Set<string>();
    const items: StallEvent[] = [];
    const end = query.page * 20;
    for await (const event of lines<StallEvent>(join(this.root, 'events', day, filename(key)))) {
      if (!event?.id || !Array.isArray(event.tags) || ids.has(event.id)) continue;
      if (query.tag && !event.tags.some((t) => t === query.tag)) continue;
      if (query.level && query.level !== event.level) continue;
      if (
        q &&
        ![event.id, event.pid, stallLevels[event.level], ...event.tags.map((tag) => eventTags[tag])]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
        continue;
      ids.add(event.id);
      items.push(event);
      if (items.length > end) items.shift();
    }
    return { items: items.reverse().slice(end - 20, end), total: ids.size };
  }
  // Only closed hours rotate. Publish a complete replacement before removing its source.
  async rotate(now = Date.now()) {
    const hour = Math.floor(now / hourMs);
    for (const [tier, age, next] of [
      [5, 24, 60],
      [60, 168, 300],
      [300, 720, 0],
      [0, 90, 0],
    ] as const) {
      const root = join(this.root, tier ? tier + 's' : 'events');
      for (const dir of await directory(root)) {
        if (!dir.isDirectory()) continue;
        if (
          tier
            ? !/^\d+$/.test(dir.name) || Number(dir.name) >= hour - age
            : !/^\d{4}-\d{2}-\d{2}$/.test(dir.name) ||
              dir.name >= localDate(now - age * 24 * hourMs)
        )
          continue;
        const folder = join(root, dir.name);
        for (const file of await directory(folder)) {
          if (!file.isFile() || !ownFile.test(file.name)) continue;
          const path = join(folder, file.name);
          try {
            if (next && Number(dir.name) >= hour - 720) {
              const rows = await readSamples(path);
              if (!rows.length) continue;
              const target = join(this.root, next + 's', dir.name);
              await mkdir(target, { recursive: true, mode: 0o700 });
              const out = join(target, file.name);
              await writeFile(
                out + '.tmp',
                aggregate(rows, next)
                  .map((row) => JSON.stringify(row))
                  .join('\n') + '\n',
                { mode: 0o600 },
              );
              await rename(out + '.tmp', out);
            }
            await unlink(path);
            this.opened.delete(path);
          } catch (error) {
            this.failed(error);
          }
        }
        await rmdir(folder).catch((error) => {
          if (!missing(error) && error.code !== 'ENOTEMPTY') throw error;
        });
      }
    }
  }
}
