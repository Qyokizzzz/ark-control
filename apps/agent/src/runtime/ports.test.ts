import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import { expect, it } from 'vitest';
import { checkGamePorts } from './ports';

it('reports the occupied query and RCON ports by protocol', async () => {
  const query = createSocket('udp4');
  const rcon = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      query.once('error', reject);
      query.bind(0, '0.0.0.0', resolve);
    });
    await new Promise<void>((resolve, reject) => {
      rcon.once('error', reject);
      rcon.listen(0, '0.0.0.0', resolve);
    });
    const queryPort = query.address().port;
    const endpoint = rcon.address();
    if (!endpoint || typeof endpoint === 'string') throw new Error('Missing RCON port');
    await expect(
      checkGamePorts({ gamePort: 7777, queryPort, rconPort: endpoint.port }),
    ).rejects.toThrow(`查询端口 ${queryPort}/UDP 被占用，RCON 端口 ${endpoint.port}/TCP 被占用`);
  } finally {
    await Promise.allSettled([
      new Promise<void>((resolve) => query.close(resolve)),
      new Promise<void>((resolve) => rcon.close(() => resolve())),
    ]);
  }
});
