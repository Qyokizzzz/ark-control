import type { Instance } from '../types';
import { effectiveGameConfig } from '../game-config';

function publicEndpoint(address: string, queryPort: number) {
  const raw = address
    .trim()
    .replace(/^[a-z][a-z\d+.-]*:\/\//iu, '')
    .replace(/\/.*$/u, '');
  if (!raw) return null;
  const bracketed = /^\[([^\]]+)\](?::\d{1,5})?$/u.exec(raw);
  if (bracketed) return `[${bracketed[1]}]:${queryPort}`;
  const hostWithPort = /^([^:]+):\d{1,5}$/u.exec(raw);
  const host = hostWithPort?.[1] ?? raw;
  return host.includes(':') ? `[${host}]:${queryPort}` : `${host}:${queryPort}`;
}

export const mapDisplayOrder = (
  a: Pick<Instance, 'id' | 'createdAt'>,
  b: Pick<Instance, 'id' | 'createdAt'>,
) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);

export function mapPublicAddress(
  instance: Pick<Instance, 'config' | 'queryPort'>,
  address?: string,
) {
  const { sessionName, pve } = effectiveGameConfig(instance.config);
  return { sessionName, pve, endpoint: publicEndpoint(address ?? '', instance.queryPort) };
}
