import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import type { Instance } from '@ark-control/common';

function probeUdp(port: number) {
  return new Promise<void>((resolve, reject) => {
    const socket = createSocket('udp4');
    socket.once('error', (error) => {
      try {
        socket.close();
      } catch {
        // A socket that failed before binding may already be closed.
      }
      reject(error);
    });
    socket.bind({ address: '0.0.0.0', port, exclusive: true }, () => socket.close(resolve));
  });
}

function probeTcp(port: number) {
  return new Promise<void>((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', reject);
    server.listen({ host: '0.0.0.0', port, exclusive: true }, () =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
}

export async function checkGamePorts(
  instance: Pick<Instance, 'gamePort' | 'queryPort' | 'rconPort'>,
) {
  const ports = [
    { port: instance.gamePort, label: '游戏端口', protocol: 'UDP', probe: probeUdp },
    { port: instance.gamePort + 1, label: '游戏附属端口', protocol: 'UDP', probe: probeUdp },
    { port: instance.queryPort, label: '查询端口', protocol: 'UDP', probe: probeUdp },
    { port: instance.rconPort, label: 'RCON 端口', protocol: 'TCP', probe: probeTcp },
  ];
  const checks = await Promise.allSettled(ports.map(({ port, probe }) => probe(port)));
  const errors = checks.flatMap((check, index) => {
    if (check.status === 'fulfilled') return [];
    const { port, label, protocol } = ports[index]!;
    const code = (check.reason as NodeJS.ErrnoException | undefined)?.code;
    const detail = code === 'EADDRINUSE' ? '被占用' : '无法绑定' + (code ? '（' + code + '）' : '');
    return [`${label} ${port}/${protocol} ${detail}`];
  });
  if (errors.length) throw new Error(errors.join('，') + '。');
}
