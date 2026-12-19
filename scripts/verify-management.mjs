import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function verifyManagement(context) {
  const {
    api,
    apiUrl,
    page,
    host,
    hostRoot,
    work,
    root,
    launch,
    availablePort,
    waitFor,
    dashboard,
    passed,
    agent,
    fakeMetrics,
  } = context;
  const steamId = '76561198000000001';
  const map = await api(
    '/instances',
    'POST',
    {
      name: '经济联调孤岛',
      hostId: host.id,
      map: 'TheIsland',
      clusterId: 'economy-verification',
      gamePort: await availablePort(),
      queryPort: await availablePort(),
      rconPort: await availablePort(),
      serverFileSource: 'download',
      autoBranchUpdate: false,
    },
    201,
  );
  const scopeId = `cluster:${map.clusterId}`;
  const binary = join(
    hostRoot,
    'instances',
    map.id,
    'ShooterGame/Binaries/Win64/ShooterGameServer.exe',
  );
  await mkdir(dirname(binary), { recursive: true });
  await writeFile(join(dirname(binary), '../../ShooterGame.uproject'), '{"FileVersion":3}');
  const compiler = join(
    process.env.WINDIR ?? 'C:/Windows',
    'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
  );
  const compiled = launch(
    compiler,
    ['/nologo', '/target:exe', `/out:${binary}`, join(root, 'tests/fixtures/FakeArk.cs')],
    { label: 'compile-economy-fixture' },
  );
  assert.equal(
    await new Promise((yes, no) => {
      compiled.once('error', no);
      compiled.once('exit', yes);
    }),
    0,
  );
  const scope = () => api(`/management?${new URLSearchParams({ scopeId })}`);
  await waitFor(
    async () => (await dashboard()).instances.find((instance) => instance.id === map.id)?.installed,
    '经济测试文件识别',
  );
  await fakeMetrics();
  await api(
    `/instances/${map.id}/commands`,
    'POST',
    { kind: 'start', idempotencyKey: randomUUID() },
    201,
  );
  await waitFor(
    async () =>
      (await dashboard()).instances.find((instance) => instance.id === map.id)?.status ===
      'running',
    '经济测试地图启动',
    60000,
  );
  const password = 'fixture-admin-' + randomUUID();
  const settingsPath = join(
    hostRoot,
    'instances',
    map.id,
    'ShooterGame/Saved/Config/WindowsServer/GameUserSettings.ini',
  );
  const adminGroups = () => api('/clusters/admin-passwords');
  const passwordStatus = async () =>
    (await adminGroups()).find(({ id }) => id === map.clusterId).maps[0].status;
  assert.equal(await passwordStatus(), 'individual');
  assert.ok(!(await readFile(settingsPath, 'utf8')).includes(password));
  await page.goto(`${apiUrl}/instances`);
  await page.getByRole('link', { name: '互通组设置', exact: true }).click();
  await page.getByLabel('输入新的游戏管理员密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '保存密码', exact: true }).click();
  await page.getByText('等待下次启动', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('输入新的游戏管理员密码', { exact: true }).inputValue(), '');
  assert.equal(await passwordStatus(), 'restart');
  assert.ok(!(await readFile(settingsPath, 'utf8')).includes(password));
  assert.ok(!JSON.stringify(await adminGroups()).includes(password));
  assert.ok(!JSON.stringify(await dashboard()).includes(password));
  const restart = await api(
    `/instances/${map.id}/commands`,
    'POST',
    { kind: 'restart', idempotencyKey: randomUUID(), countdownSeconds: 0 },
    201,
  );
  await waitFor(
    async () => {
      const command = (await dashboard()).commands.find(({ id }) => id === restart.id);
      if (command?.status === 'failed') throw new Error(command.error);
      return command?.status === 'succeeded' && (await passwordStatus()) === 'applied';
    },
    '旧密码正常停服，新密码启动并通过 RCON',
    60000,
  );
  const ini = await readFile(settingsPath, 'utf8');
  assert.ok(ini.split(/\r?\n/).includes(`ServerAdminPassword=${password}`));
  passed('互通组密码由页面设置，运行中的地图沿用旧密码停服，重启后使用新密码通过 RCON');
  await api(
    '/management/players',
    'POST',
    { scopeId, steamId, name: '中文经济玩家', note: '联调档案' },
    201,
  );
  await waitFor(
    async () =>
      (await scope()).players.some(
        (player) => player.steamId === steamId && player.onlineMaps.length && player.balance === 0,
      ),
    '后台自动采样并创建平台玩家',
    50000,
  );
  await page.goto(`${apiUrl}/players`);
  await page.getByRole('combobox', { name: '互通组 / 独立服' }).click();
  await page.getByRole('option', { name: map.clusterId, exact: true }).click();
  const action = async (kind, values = {}) => {
    const jobs = await api(
      '/management/actions',
      'POST',
      {
        scopeId,
        steamId,
        kind,
        idempotencyKey: randomUUID(),
        reason: '本地联调（游戏插件由替身模拟）',
        ...values,
      },
      201,
    );
    return jobs[0];
  };
  const finished = async (id, status = 'succeeded') =>
    waitFor(
      async () => {
        const task = (await scope()).tasks.find((item) => item.id === id);
        if (task && !['queued', 'leased', 'executing'].includes(task.status)) {
          assert.equal(task.status, status, JSON.stringify(task));
          return task;
        }
        return false;
      },
      `管理任务 ${id}`,
      60000,
    );
  await finished((await action('coins', { amount: 1000 })).id);
  const key = randomUUID();
  const coinInput = {
    scopeId,
    steamId,
    kind: 'coins',
    amount: 100,
    idempotencyKey: key,
    reason: '重复提交验收',
  };
  const grant = (await api('/management/actions', 'POST', coinInput, 201))[0];
  const duplicate = (await api('/management/actions', 'POST', coinInput, 201))[0];
  assert.equal(grant.id, duplicate.id);
  await finished(grant.id);
  assert.equal((await scope()).players.find((player) => player.steamId === steamId).balance, 1100);
  await page.getByRole('heading', { name: '1100 金币', exact: true }).waitFor();
  await page.getByRole('status').filter({ hasText: '调整金币 · 成功' }).waitFor();
  await api('/management/actions', 'POST', { ...coinInput, amount: 101 }, 400);
  passed('平台账本重复请求只结算一次');
  await finished((await action('vip-grant', { group: 'VIP', hours: 24 })).id);
  const state = await scope();
  assert.equal(state.players.find((player) => player.steamId === steamId).vip[0].group, 'VIP');
  await finished((await action('vip-grant', { group: 'VIP', hours: 1 })).id);
  assert.equal(
    Date.parse((await scope()).players.find((p) => p.steamId === steamId).vip[0].expiresAt) -
      Date.parse(state.players.find((p) => p.steamId === steamId).vip[0].expiresAt),
    3600000,
  );
  await finished((await action('vip-revoke', { group: 'VIP' })).id);
  assert.equal((await scope()).players.find((player) => player.steamId === steamId).vip.length, 0);
  passed('平台 VIP 发放、续期和撤销');
  const other = await api(
    '/instances',
    'POST',
    {
      name: '经济隔离独立服',
      hostId: host.id,
      map: 'TheIsland',
      gamePort: await availablePort(),
      queryPort: await availablePort(),
      rconPort: await availablePort(),
      autoBranchUpdate: false,
    },
    201,
  );
  const otherScope = `instance:${other.id}`;
  await api(
    '/management/players',
    'POST',
    { scopeId: otherScope, steamId, name: '同一玩家的独立服档案' },
    201,
  );
  const isolated = await api(`/management?${new URLSearchParams({ scopeId: otherScope })}`);
  assert.equal(isolated.players[0].balance, 0);
  assert.equal(isolated.players[0].vip.length, 0);
  await api(
    '/instances',
    'POST',
    {
      name: '混用分支',
      hostId: host.id,
      map: 'TheIsland',
      clusterId: map.clusterId,
      branch: 'preaquatica',
      gamePort: await availablePort(),
      queryPort: await availablePort(),
      rconPort: await availablePort(),
    },
    400,
  );
  const beta = await api(
    '/instances',
    'POST',
    {
      name: '358 兼容分支',
      hostId: host.id,
      map: 'TheIsland',
      branch: 'preaquatica',
      autoBranchUpdate: false,
      gamePort: await availablePort(),
      queryPort: await availablePort(),
      rconPort: await availablePort(),
    },
    201,
  );
  assert.equal(beta.branch, 'preaquatica');
  passed('同 SteamID 跨独立服经济隔离，公开 / preaquatica 分支选择及互通组混用拒绝');
  const config = { ShopItems: { stone: { Type: 'item', Description: '石头', Price: 10 } } };
  await api('/management/shop', 'POST', { scopeId, revision: 0, config }, 201);
  const publish = { scopeId, revision: 1, reason: '联调发布' };
  await api('/management/shop/platform', 'POST', publish, 201);
  await api('/management/shop/platform', 'POST', publish, 201);
  assert.equal((await scope()).shop.publishedRevision, 1);
  passed('平台共享配置按互通组发布');
  const network = await api(
    '/connections',
    'POST',
    {
      name: '设备联调入口',
      controllerHostId: host.id,
      instanceId: map.id,
      peers: ['tcp://127.0.0.1:11010'],
      enabled: true,
    },
    201,
  );
  const invite = await api(
    `/connections/${network.id}/invites`,
    'POST',
    { name: '已绑定玩家', steamId, autoLaunch: false },
    201,
  );
  const response = await fetch(`${apiUrl}/api/connections/invites/${invite.id}/download`, {
    headers: { Authorization: `Bearer ${context.accessToken}` },
  });
  assert.equal(response.status, 200);
  const binaryPackage = Buffer.from(await response.arrayBuffer());
  const magic = Buffer.from('ARKCONNECT-V1-END');
  const size = binaryPackage.readInt32LE(binaryPackage.length - magic.length - 4);
  const bootstrap = JSON.parse(
    binaryPackage
      .subarray(
        binaryPackage.length - magic.length - 4 - size,
        binaryPackage.length - magic.length - 4,
      )
      .toString(),
  );
  assert.equal(bootstrap.steamId, steamId);
  const device = 'a'.repeat(64);
  const manifest = async (includeDevice = true) => {
    const result = await fetch(`${apiUrl}/api/connect/${invite.id}/manifest`, {
      headers: {
        'x-connect-key': bootstrap.inviteToken,
        ...(includeDevice ? { 'x-connect-device': device, 'x-connect-device-consent': 'v1' } : {}),
      },
    });
    return { status: result.status, body: await result.json() };
  };
  assert.equal((await manifest(false)).status, 403);
  const initial = await manifest();
  assert.equal(initial.status, 200);
  assert.equal(JSON.parse(Buffer.from(initial.body.data.payload, 'base64')).enabled, true);
  await agent('/management/presence', {
    samples: [
      {
        instanceId: map.id,
        sampledAt: new Date().toISOString(),
        source: 'bridge',
        players: [{ steamId, name: '设备玩家', ip: '127.0.0.1' }],
      },
    ],
  });
  await action('ban', { ips: ['127.0.0.1'] }).then(
    () => assert.fail('回环地址不能封禁'),
    () => undefined,
  );
  await finished((await action('ban', { devices: [device] })).id);
  const blocked = JSON.parse(Buffer.from((await manifest()).body.data.payload, 'base64'));
  assert.equal(blocked.deviceBlocked, true);
  assert.equal(blocked.enabled, false);
  const ban = (await scope()).bans.find((item) => !item.revokedAt);
  await finished((await action('unban', { banId: ban.id })).id);
  assert.equal(
    JSON.parse(Buffer.from((await manifest()).body.data.payload, 'base64')).enabled,
    true,
  );
  await api(`/connections/${network.id}`, 'DELETE');
  passed('绑定客户端凭据、无同意信息拒绝、设备封禁与解封的签名配置，回环 IP 封禁拒绝');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const [path, title] of [
      ['players', '用户管理'],
      ['shop', '商店管理'],
    ]) {
      await page.goto(`${apiUrl}/${path}`);
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
      const selector = page.getByRole('combobox').first();
      await selector.click();
      await page.getByRole('option', { name: map.clusterId, exact: true }).click();
      await page.getByRole('listbox').waitFor({ state: 'hidden' });
      await page
        .getByText(path === 'players' ? 'SteamID ' + steamId : '石头', { exact: true })
        .first()
        .waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({
        path: join(work, `${path}-${width}.png`),
        fullPage: true,
        animations: 'disabled',
      });
    }
  }
  passed('用户与原生商店页面真实浏览器检查：1440px 桌面、390px 手机无横向溢出');
  await api(
    `/instances/${map.id}/commands`,
    'POST',
    { kind: 'stop', countdownSeconds: 0, idempotencyKey: randomUUID() },
    201,
  );
  await waitFor(
    async () =>
      (await dashboard()).instances.find((item) => item.id === map.id)?.status === 'stopped',
    '关闭经济测试地图',
    30000,
  );
  for (const item of [map, other, beta])
    await api(
      `/instances/${item.id}/commands`,
      'POST',
      { kind: 'delete', idempotencyKey: randomUUID() },
      201,
    );
  await waitFor(
    async () =>
      (await dashboard()).commands
        .filter(
          (item) => item.kind === 'delete' && [map.id, other.id, beta.id].includes(item.instanceId),
        )
        .every((item) => item.status === 'succeeded'),
    '经济测试地图清理',
    30000,
  );
}
