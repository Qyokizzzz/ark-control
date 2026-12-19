import { afterEach, expect, it, vi } from 'vitest';
import type { Bot } from '@ark-control/common';
import { QqClient } from './qq.client';

vi.mock('@/infrastructure', () => ({
  Database: class {},
  config: { QQ_API_BASE: 'https://qq.example' },
}));
vi.mock('./platform-bot', () => ({ isPlatformBot: () => false }));
const bot = { enabled: true, id: 'bot' } as Bot;
function setup() {
  const client = new QqClient({} as never);
  vi.spyOn(client, 'token').mockResolvedValue('test');
  const post = vi.fn();
  vi.stubGlobal('fetch', post);
  return { client, post };
}
afterEach(() => vi.unstubAllGlobals());
it('mentions the sender only, escaping untrusted QQ markup and preserving lines', async () => {
  const { client, post } = setup();
  post.mockResolvedValue(Response.json({ id: 'ok' }));
  await client.reply(
    bot,
    'group',
    'msg',
    '【本服直连】\n服名<qqbot-at-everyone />\n103.45.134.51:27026',
    'member-1',
  );
  const body = JSON.parse(post.mock.calls[0]![1].body);
  expect(body).toMatchObject({ msg_id: 'msg', msg_seq: 1, msg_type: 2 });
  expect(body.markdown.content).toBe(
    '<qqbot-at-user id="member-1" />\r【本服直连】\r服名&lt;qqbot-at-everyone /&gt;\r103.45.134.51:27026',
  );
});
it('retains plain text on explicit markdown rejection and never retries an ambiguous send', async () => {
  const { client, post } = setup();
  post
    .mockResolvedValueOnce(Response.json({ code: 40034001 }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ id: 'ok' }));
  await client.reply(bot, 'group', 'msg', '查询结果', 'member');
  expect(JSON.parse(post.mock.calls[1]![1].body)).toMatchObject({
    msg_type: 0,
    content: '查询结果',
    msg_id: 'msg',
  });
  post.mockRejectedValueOnce(new Error('timeout'));
  await expect(client.reply(bot, 'group', 'other', '查询结果', 'member')).rejects.toMatchObject({
    outcome: 'uncertain',
  });
  expect(post).toHaveBeenCalledTimes(3);
});
