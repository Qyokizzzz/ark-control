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
  assert.deepEqual(
    view.settings.lottery.map(({ kind }) => kind),
    ['coins', 'dino', 'materials'],
  );
  assert.equal(view.settings.lottery[0].coins, 100);
  assert.equal(view.settings.lottery[1].speciesId, 'dodo_character_bp');
  assert.deepEqual(view.settings.lottery[2].itemIds, ['primalitemresource_wood']);
  passed('浏览器配置打卡倍率和间隔，复用两种发放弹窗保存三类奖项和多条别名');
  if (fakeMetrics) {
    const now = new Date().toISOString();
    await fakeMetrics(
      [
        {
          id: instance.id,
          status: 'stopped',
          installed: true,
          cpuPercent: 0,
          memoryMb: 0,
          pid: null,
          startedAt: null,
          lastError: null,
          buildId: null,
          plugins: {
            checkedAt: now,
            pid: null,
            installed: ['ark-control-qq-commands'],
            loaded: null,
          },
        },
      ],
      ['server-plugins-v1', 'qq-command-aliases-v1'],
    );
    const current = await agent('/poll', undefined, 'qq-command-aliases-v1');
    assert.deepEqual(current.instances.find((map) => map.id === instance.id).qqCommands.lottery, [
      '/抽奖',
      '/cj',
    ]);
    const legacyAgent = await agent('/poll');
    assert.equal(legacyAgent.instances.find((map) => map.id === instance.id).qqCommands, undefined);
    passed('新版主机助手收到对应地图的指令别名，旧版仍可轮询');
  }
  const other = await api(settings(second) + scopeQuery);
  assert.equal(other.otherBot, true);
  assert.equal(other.settings, null);
  assert.deepEqual(other.links, []);
  await api(settings(second), 'PUT', view.settings, 409);
  passed('机器人业务按机器人区分，旧部落日志订阅直达，群指令可添加和保存');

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
  assert.match(native.replies[0]?.text ?? '', /绑定 [A-Za-z0-9_-]{12}/);
  assert.deepEqual(await agent('/player-guard/batch', event(bind)), native);
  const aliasReply = await agent(
    '/qq-commands/batch',
    event({ ...bind, id: randomUUID(), kind: 'lottery', command: '/CJ', qq: undefined }),
  );
  assert.match(aliasReply.replies[0]?.text ?? '', /先在游戏里输入 \/绑定/);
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
}
