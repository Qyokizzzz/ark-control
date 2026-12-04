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
  await page.getByRole('spinbutton', { name: '每日打卡金币', exact: true }).fill('100');
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.getByText('群指令配置已保存。', { exact: true }).waitFor();
  const view = await api(settings(first) + scopeQuery);
  assert.equal(view.settings.groupId, groups[0].id);
  assert.equal(view.settings.checkInCoins, 100);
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
