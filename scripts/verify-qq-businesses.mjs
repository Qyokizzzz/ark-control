import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function verifyQqBusinesses({
  page,
  api,
  agent,
  dashboard,
  passed,
  bots,
  groups,
  instance,
  fakeMetrics,
  qqPlayerCommand,
}) {
  const [first, second] = bots;
  const guard = '玩家防护';
  const commands = '群指令';
  const tribeLogs = '部落日志';
  const topic = (bot, path) => `/bots/${bot.id}/${path}`;
  const settings = (bot) => topic(bot, 'group-commands/settings');
  const scopeId = 'instance:' + instance.id;
  const scopeQuery = '?' + new URLSearchParams({ scopeId });
  const all = await dashboard();
  const legacy = all.subscriptions.find((sub) => sub.botId === first.id);
  assert.ok(legacy);
  await api(topic(second, 'tribe-logs/' + legacy.id), 'PATCH', legacy, 404);
  assert.equal(all.bots.find((bot) => bot.id === first.id).businesses.includes('tribe-logs'), true);

  await page.getByRole('link', { name: 'QQ 机器人', exact: true }).click();
  const card = page.getByRole('region', { name: first.name });
  await card.getByRole('link', { name: tribeLogs, exact: true }).click();
  await page.getByRole('heading', { name: tribeLogs, exact: true }).waitFor();
  await page.getByRole('cell', { name: legacy.customer, exact: true }).waitFor();
  assert.equal(await page.getByRole('cell', { name: '测试客户', exact: true }).count(), 0);
  await page.getByRole('main').getByRole('link', { name: 'QQ 机器人', exact: true }).click();
  await card.getByRole('button', { name: '添加业务', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: '业务', exact: true }).click();
  assert.equal(await page.getByRole('option', { name: tribeLogs, exact: true }).count(), 0);
  await page.getByRole('option', { name: commands, exact: true }).click();
  await dialog.getByRole('button', { name: '添加业务', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  await card.getByRole('link', { name: commands, exact: true }).click();
  await page.getByRole('heading', { name: commands, exact: true }).waitFor();
  await page
    .getByRole('region', { name: '普通用户指令' })
    .getByLabel('我的信息（游戏 / QQ）', { exact: true })
    .waitFor();
  await page
    .getByRole('region', { name: '管理员指令' })
    .getByLabel('查询资料（QQ）', { exact: true })
    .waitFor();
  assert.equal(await page.getByLabel(/设置昵称/).count(), 0);
  await page.getByRole('combobox', { name: /已接入 QQ 群/ }).click();
  assert.equal(await page.getByRole('option', { name: /客户推送验收群/ }).count(), 0);
  await page.getByRole('option', { name: /默认推送验收群/ }).click();
  assert.equal(
    await page.getByRole('spinbutton', { name: '打卡金币倍率', exact: true }).inputValue(),
    '1',
  );
  await page.getByRole('spinbutton', { name: '打卡金币倍率', exact: true }).fill('2.5');
  await page.getByRole('spinbutton', { name: '打卡间隔（分钟）', exact: true }).fill('60');
  const lotteryAliases = page.getByRole('combobox', { name: '抽奖（游戏 / QQ）', exact: true });
  await lotteryAliases.fill('/cj');
  await lotteryAliases.press('Enter');
  await page.getByLabel('启用游戏内自杀', { exact: true }).check();
  await page.getByRole('spinbutton', { name: '手铐状态金币', exact: true }).fill('8000');
  const suicideAliases = page.getByRole('combobox', { name: '自杀别名（游戏）', exact: true });
  await suicideAliases.fill('/die');
  await suicideAliases.press('Enter');

  await page.getByRole('button', { name: '添加金币', exact: true }).click();
  const coins = page.getByRole('dialog', { name: '添加金币' });
  await coins.getByRole('spinbutton', { name: '金币数量' }).fill('100');
  await coins.getByRole('button', { name: '确定', exact: true }).click();
  await coins.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '添加恐龙', exact: true }).click();
  const dino = page.getByRole('dialog', { name: '添加恐龙' });
  await dino.getByRole('combobox', { name: '恐龙种类' }).fill('渡渡鸟');
  await page.getByRole('option', { name: '渡渡鸟', exact: true }).click();
  await dino.getByRole('button', { name: '确定', exact: true }).click();
  await dino.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '添加物资', exact: true }).click();
  const materials = page.getByRole('dialog', { name: '添加物资' });
  await materials.getByRole('combobox', { name: '基础物资' }).fill('木头');
  await page.getByRole('option', { name: '木头 · Wood', exact: true }).click();
  await materials.getByRole('spinbutton', { name: '每种数量' }).fill('50');
  await materials.getByRole('button', { name: '确定', exact: true }).click();
  await materials.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.getByText('群指令配置已保存。', { exact: true }).waitFor();
  const view = await api(settings(first) + scopeQuery);
  assert.equal(view.settings.groupId, groups[0].id);
  assert.equal(view.settings.checkInSource, 'shop');
  assert.equal(view.settings.checkInMultiplier, 2.5);
  assert.equal(view.settings.checkInIntervalMinutes, 60);
  assert.deepEqual(view.settings.aliases.lottery, ['/抽奖', '/cj']);
  const suicide = {
    enabled: true,
    aliases: ['/kill', '/zs', '/自杀', '/die'],
    requirePermission: false,
    prices: { normal: 100, handcuffed: 8000, noglin: 10000 },
  };
  assert.deepEqual(view.settings.suicide, suicide);
  assert.deepEqual(
    view.settings.lottery.map(({ kind }) => kind),
    ['coins', 'dino', 'materials'],
  );
  assert.equal(view.settings.lottery[0].coins, 100);
  assert.equal(view.settings.lottery[1].speciesId, 'dodo_character_bp');
  assert.deepEqual(view.settings.lottery[2].itemIds, ['primalitemresource_wood']);
  passed('浏览器配置打卡倍率和间隔，复用两种发放弹窗保存三类奖项和多条别名');
  const report = (status, startedAt = null) => ({
    id: instance.id,
    status,
    installed: true,
    cpuPercent: 0,
    memoryMb: 0,
    pid: startedAt ? 32001 : null,
    startedAt,
    lastError: null,
    buildId: null,
    plugins: { checkedAt: new Date().toISOString(), pid: null, installed: [], loaded: null },
  });
  if (fakeMetrics) {
    await fakeMetrics([report('stopped')], ['server-plugins-v1']);
    const legacyAgent = await agent('/poll');
    assert.equal(legacyAgent.instances.find((map) => map.id === instance.id).qqCommands, undefined);
    const current = await agent('/poll', undefined, 'qq-command-aliases-v1');
    assert.deepEqual(current.instances.find((map) => map.id === instance.id).qqCommands.lottery, [
      '/抽奖',
      '/cj',
    ]);
    assert.equal(
      current.instances.find((map) => map.id === instance.id).qqCommands.bind,
      undefined,
    );
    await fakeMetrics([report('stopped')], ['server-plugins-v1', 'qq-command-aliases-v1']);
    const viaHeartbeat = await agent('/poll');
    assert.deepEqual(
      viaHeartbeat.instances.find((map) => map.id === instance.id).qqCommands.lottery,
      ['/抽奖', '/cj'],
    );
    assert.deepEqual(current.instances.find((map) => map.id === instance.id).qqCommands.suicide, {
      ...suicide,
      shopMode: 'arkshop',
    });
    passed('后台插件清单未上报时仍下发别名，轮询缺少特性头时回退到主机心跳');
    passed('后台保存自杀别名和三档收费，并把配置下发到本组地图');
  }
  const other = await api(settings(second) + scopeQuery);
  assert.equal(other.otherBot, true);
  assert.equal(other.settings, null);
  assert.deepEqual(other.links, []);
  await api(settings(second), 'PUT', view.settings, 409);
  passed('机器人业务按机器人区分，旧部落日志订阅直达，群指令可添加和保存');
  await api(settings(first), 'PUT', {
    ...view.settings,
    lottery: [{ kind: 'coins', coins: 0, weight: 1 }],
  });

  const base = {
    at: new Date().toISOString(),
    player: { steamId: '76561198000000001', steamName: 'Local test', gameName: 'QQ 测试玩家' },
  };
  const bind = {
    ...base,
    id: randomUUID(),
    stream: 'commands',
    kind: 'bind',
    qq: '12345678',
  };
  const event = (entry) => ({ instanceId: instance.id, events: [entry] });
  const native = await agent('/qq-commands/batch', event(bind));
  assert.match(native.replies[0]?.text ?? '', /QQ 群.*SteamID/);
  assert.deepEqual(await agent('/player-guard/batch', event(bind)), native);
  assert.deepEqual((await api(settings(first) + scopeQuery)).links, []);
  assert.match(await qqPlayerCommand('/打卡'), /绑定 你的SteamID/);
  const aliasReply = await agent(
    '/qq-commands/batch',
    event({ ...bind, id: randomUUID(), kind: 'lottery', command: '/CJ', qq: undefined }),
  );
  assert.match(aliasReply.replies[0]?.text ?? '', /未中奖/);
  passed('未绑定玩家可在游戏内执行扩展指令，旧游戏内绑定只提示新入口');
  assert.match(await qqPlayerCommand('/绑定 ' + base.player.steamId), /已绑定 SteamID/);
  assert.match(
    await qqPlayerCommand('/绑定 ' + base.player.steamId, 'another-member'),
    /这个 SteamID 已绑定/,
  );
  assert.match(await qqPlayerCommand('/我的信息'), /^VIP .+\n金币余额 .+$/u);
  assert.match(await qqPlayerCommand('/查询资料 ' + base.player.steamId), /管理员权限/);
  const adminId = '76561198000000002';
  assert.match(await qqPlayerCommand('/绑定 ' + adminId, 'admin-member'), /已绑定 SteamID/);
  const linked = await api(settings(first) + scopeQuery);
  assert.equal(linked.links.length, 2);
  assert.equal(linked.links.find((link) => link.steamId === adminId)?.groupAuthorized, true);
  await api(settings(first), 'PUT', { ...linked.settings, moderatorSteamIds: [adminId] });
  await agent(
    '/qq-commands/batch',
    event({
      ...base,
      id: randomUUID(),
      at: new Date().toISOString(),
      stream: 'presence',
      tribe: { id: 123, name: '验收部落' },
    }),
  );
  assert.match(
    await qqPlayerCommand('/查询资料 ' + base.player.steamId, 'admin-member'),
    /SteamID.+\n游戏名称 QQ 测试玩家\n下线前地图.+\n各地图部落\n.+ · 验收部落\nVIP .+\n金币余额 .+/u,
  );
  passed('签名 QQ 回调直接绑定，普通玩家只查询自己的 VIP 和余额，管理员可查看玩家与部落资料');

  await page.getByRole('link', { name: '用户管理', exact: true }).click();
  await page.getByText(/群名片参考.*验收部落.*QQ 测试玩家/u).waitFor();
  await page.getByRole('textbox', { name: '搜索玩家', exact: true }).fill(adminId);
  await page.getByRole('heading', { name: adminId, exact: true }).waitFor();
  await page
    .getByRole('heading', { name: 'QQ 测试玩家', exact: true })
    .waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '解除 QQ 绑定', exact: true }).click();
  await page
    .getByRole('dialog', { name: '解除 QQ 绑定', exact: true })
    .getByRole('button', { name: '确认操作', exact: true })
    .click();
  await page.getByText('已解除 QQ 绑定。', { exact: true }).waitFor();
  const remaining = await api(settings(first) + scopeQuery);
  assert.deepEqual(
    remaining.links.map((link) => link.steamId),
    [base.player.steamId],
  );
  assert.deepEqual(remaining.settings.moderatorSteamIds, []);
  passed('用户管理显示群名片参考，可为未进服的已绑定账号解绑并撤销权限');
  if (fakeMetrics) {
    const startedAt = new Date().toISOString();
    await fakeMetrics([report('running', startedAt)], ['management-v1', 'qq-player-logout-v1']);
    const logout = await agent(
      '/qq-commands/batch',
      event({ ...bind, id: randomUUID(), kind: 'logout', command: '/下线', qq: undefined }),
    );
    assert.match(logout.replies[0]?.text ?? '', /已提交下线请求/);
    assert.deepEqual(await agent('/management/poll'), []);
    const tasks = await agent('/management/poll', undefined, 'qq-player-logout-v1');
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]?.kind, 'logout');
    assert.equal(tasks[0]?.steamId, base.player.steamId);
    assert.equal(tasks[0]?.instanceId, instance.id);
    assert.equal(tasks[0]?.payload.serverStartedAt, startedAt);
    await agent('/management/tasks/' + tasks[0].id + '/ack', {
      status: 'failed',
      error: '验收未连接实际游戏进程。',
    });
    passed('下线请求只发往当前地图和本人 SteamID，旧主机助手不领取');
  }
  const anomaly = { ...base, id: randomUUID(), stream: 'anomalies', reason: 'c4-limit' };
  await agent('/player-guard/batch', event(anomaly));
  const { rows } = await api('/player-guard/logs' + scopeQuery + '&stream=anomalies');
  assert.deepEqual(
    rows.map(({ id }) => id),
    [anomaly.id],
  );
  await page.getByRole('link', { name: guard, exact: true }).click();
  await page.getByRole('heading', { name: guard, exact: true }).waitFor();
  await page.getByRole('tab', { name: '弹道分析', exact: true }).waitFor();
  assert.equal(await page.getByRole('tab', { name: /群指令|QQ 联动/ }).count(), 0);
  passed('独立群指令上报、旧主机助手兼容，玩家防护只展示防护记录');
  if (fakeMetrics) {
    const features = ['server-plugins-v1', 'server-plugin-management-v2'];
    const plugins = {
      checkedAt: new Date().toISOString(),
      pid: null,
      installed: ['arkapi', 'permissions', 'arkshop', 'custom:shop-panel'],
      loaded: null,
      dependencies: { 'custom:shop-panel': ['arkapi', 'arkshop'] },
    };
    await fakeMetrics([{ ...report('stopped'), plugins }], features);
    const endpoint = '/server-plugins/uninstall';
    await api(
      endpoint,
      'POST',
      {
        scopeId,
        mapId: instance.id,
        pluginIds: ['permissions', 'custom:absent'],
        idempotencyKey: randomUUID(),
      },
      409,
    );
    await page.goto(new URL('/instances/plugins' + scopeQuery, page.url()).href);
    await page.getByRole('button', { name: '卸载插件', exact: true }).click();
    const uninstall = page.getByRole('dialog', { name: '卸载地图插件', exact: true });
    const select = uninstall.getByRole('combobox', { name: '插件', exact: true });
    const submit = uninstall.getByRole('button', { name: '卸载插件', exact: true });
    assert.equal(await submit.isDisabled(), true);
    await select.click();
    await page.getByRole('option', { name: 'Permissions', exact: true }).click();
    await page.getByRole('listbox').waitFor();
    await page.keyboard.press('Escape');
    await uninstall
      .getByText('卸载后，以下插件可能无法加载或使用：ArkShop、shop-panel', { exact: true })
      .waitFor();
    await select.click();
    await page.getByRole('option', { name: 'ArkShop', exact: true }).click();
    await page.keyboard.press('Escape');
    await uninstall
      .getByText('卸载后，以下插件可能无法加载或使用：shop-panel', { exact: true })
      .waitFor();
    const submitted = page.waitForResponse((response) => response.url().endsWith(endpoint));
    await submit.click();
    await uninstall.waitFor({ state: 'hidden' });
    const submission = await submitted;
    assert.equal(submission.status(), 201);
    const payload = submission.request().postDataJSON();
    assert.deepEqual(payload.pluginIds, ['arkshop', 'permissions']);
    const queued = (await submission.json()).data;
    assert.equal(queued.commandIds.length, 2);
    assert.deepEqual(
      await api(endpoint, 'POST', { ...payload, pluginIds: [...payload.pluginIds].reverse() }, 201),
      queued,
    );
    const pollRemoval = async () => {
      const { commands } = await agent('/poll', undefined, features.join(','));
      return commands.find(({ kind }) => kind === 'uninstall-plugin');
    };
    const first = await pollRemoval();
    assert.ok(queued.commandIds.includes(first?.id));
    assert.equal(await pollRemoval(), undefined);
    await agent('/commands/' + first.id + '/ack', {
      status: 'failed',
      error: '验收用卸载失败',
    });
    const second = await pollRemoval();
    assert.ok(second && second.id !== first.id && queued.commandIds.includes(second.id));
    const remaining = plugins.installed.filter((id) => id !== second.payload.pluginId);
    await agent('/commands/' + second.id + '/ack', {
      status: 'succeeded',
      progress: '卸载完成',
      result: { plugins: { ...plugins, installed: remaining } },
    });
    const mapStatus = async () =>
      (await api('/server-plugins')).maps.find((map) => map.id === instance.id);
    assert.equal((await mapStatus()).task.status, 'failed');
    assert.deepEqual((await mapStatus()).report.installed, remaining);

    const retry = await api(
      endpoint,
      'POST',
      {
        scopeId,
        mapId: instance.id,
        pluginId: first.payload.pluginId,
        idempotencyKey: randomUUID(),
      },
      201,
    );
    const retried = await pollRemoval();
    assert.equal(retried?.id, retry.commandId);
    await agent('/commands/' + retried.id + '/ack', {
      status: 'succeeded',
      progress: '卸载完成',
      result: {
        plugins: {
          ...plugins,
          installed: remaining.filter((id) => id !== retried.payload.pluginId),
        },
      },
    });
    assert.deepEqual((await mapStatus()).report.installed, ['arkapi', 'custom:shop-panel']);
    await page.getByText(/缺少前置插件.*ArkShop/).waitFor();
    passed('可多选卸载地图插件，依赖警告只列保留的插件，任务逐个执行并保留失败结果');
  }
}
