import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { basename, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { inside } from '@/files';
import { redactText } from '@/privacy';

export const STARTUP_TIMEOUT_MS = 30 * 60_000;
const arkApiLogDirectory = (root: string, instanceId: string) =>
  inside(root, 'instances', instanceId, 'ShooterGame', 'Binaries', 'Win64', 'logs');

export function startupLogPaths(root: string, instanceId: string) {
  const paths = ['ArkControlProcess.log', 'ShooterGame.log'].map((name) =>
    inside(root, 'instances', instanceId, 'ShooterGame', 'Saved', 'Logs', name),
  );
  if (process.platform === 'win32')
    paths.push(inside(arkApiLogDirectory(root, instanceId), 'ArkApi.log'));
  return paths;
}

export async function findArkApiStartupLog(
  root: string,
  instanceId: string,
  pid: number,
  startedAt: string,
) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return null;
  const directory = arkApiLogDirectory(root, instanceId);
  if (
    !(await lstat(directory).catch(() => null))?.isDirectory() ||
    relative(directory, await realpath(directory))
  )
    return null;
  const pattern = new RegExp(`^ArkApi_${pid}_\\d{4}-\\d{2}-\\d{2}\\.log$`, 'i');
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries
    .filter((file) => file.isFile() && pattern.test(file.name))
    .map(({ name }) => name)
    .sort()
    .reverse();
  for (const name of names) {
    const file = inside(directory, name);
    const info = await lstat(file).catch(() => null);
    if (info?.isFile() && info.mtimeMs >= Date.parse(startedAt)) return file;
  }
  return null;
}

export const improvedCommandsFailure = (lines: readonly string[]) =>
  lines.findLast((line) =>
    /ImprovedCommands initialization failed:|\[ImprovedCommands\]\[(?:error|critical)\]|Failed to load plugin\s*-\s*ImprovedCommands\b|Plugin ImprovedCommands requires newer API version/i.test(
      line,
    ),
  );

export function startupExitMessage(logs: readonly string[], exit: string, pluginError?: string) {
  const detail =
    pluginError ??
    logs.findLast((line) =>
      /\[(?:critical|fatal|error)\]|(?:Fatal error|Unhandled Exception|Failed to read pdb|access violation)/i.test(
        line,
      ),
    );
  return (
    `游戏在启动期间退出${exit}。` + (detail ? `\n${detail}` : '请检查运行库、模组和启动日志。')
  );
}

export function redactStartupText(text: string, secrets: string[]) {
  // eslint-disable-next-line no-control-regex -- Strip terminal ANSI sequences from game output.
  let result = text.replace(/\x1b\[[0-9;]*m/g, '');
  result = redactText(result, secrets);
  return (
    result
      .replace(
        /(\b(?:ServerAdminPassword|ServerPassword|RCONPassword|MysqlPassword|MysqlPass|DatabasePassword|DB_PASSWORD|Password|AppSecret|AccessToken)["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s?&;,}]+)/gi,
        '$1[已隐藏]',
      )
      // eslint-disable-next-line no-control-regex -- Remove non-printing bytes before displaying logs.
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
      .slice(0, 500)
  );
}
interface Cursor {
  position: number;
  identity: string;
  decoder: StringDecoder;
  pending: string;
}
/** Read a bounded amount of new output, preserving split UTF-8 and handling log rotation. */
export class StartupLogReader {
  private readonly cursors = new Map<string, Cursor>();
  constructor(
    private readonly paths: string[],
    private readonly secrets: string[],
  ) {}
  async begin() {
    for (const path of this.paths) {
      const info = await stat(path).catch(() => null);
      this.cursors.set(path, {
        position: info?.size ?? 0,
        identity: info ? `${info.ino}:${info.birthtimeMs}` : '',
        decoder: new StringDecoder('utf8'),
        pending: '',
      });
    }
  }
  async collect(final = false): Promise<string[]> {
    const lines: string[] = [];
    for (const path of this.paths) {
      if (
        !(await lstat(path).catch(() => null))?.isFile() ||
        relative(path, await realpath(path).catch(() => ''))
      )
        continue;
      const file = await open(path, 'r').catch(() => null);
      if (!file) continue;
      try {
        const info = await file.stat();
        const identity = `${info.ino}:${info.birthtimeMs}`;
        let cursor = this.cursors.get(path);
        if (!cursor || cursor.identity !== identity || cursor.position > info.size) {
          cursor = { position: 0, identity, decoder: new StringDecoder('utf8'), pending: '' };
          this.cursors.set(path, cursor);
        }
        let skipped = false;
        if (info.size - cursor.position > 32 * 1024) {
          cursor.position = info.size - 32 * 1024;
          cursor.decoder = new StringDecoder('utf8');
          cursor.pending = '';
          skipped = true;
        }
        const data = Buffer.alloc(Math.max(0, info.size - cursor.position));
        if (!data.length && !final) continue;
        const bytesRead = data.length
          ? (await file.read(data, 0, data.length, cursor.position)).bytesRead
          : 0;
        cursor.position += bytesRead;
        const text =
          cursor.pending +
          cursor.decoder.write(data.subarray(0, bytesRead)) +
          (final ? cursor.decoder.end() : '');
        const parts = text.split(/\r?\n|\r/);
        cursor.pending = final ? '' : parts.pop()!.slice(-2000);
        if (skipped) parts.shift();
        for (const line of parts.slice(-10))
          if (line.trim())
            lines.push(`[${basename(path)}] ${redactStartupText(line.trim(), this.secrets)}`);
      } finally {
        await file.close();
      }
    }
    return lines.slice(-10);
  }
}
