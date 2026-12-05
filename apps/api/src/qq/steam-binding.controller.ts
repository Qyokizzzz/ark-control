import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/auth';
import { BusinessError } from '@/infrastructure';
import { steamBindingPage, steamBindingRoute } from './steam-openid';
import { SteamPlayerBindingService } from './steam-player-binding';

const escaped: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => escaped[char]!);

function html(response: Response, status: number, title: string, body: string) {
  response.status(status).set('Cache-Control', 'no-store').type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)} · 方舟控制台</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #181818; color: #f4f4f4 }
    main { max-width: 34rem; margin: 12vh auto; padding: 1.5rem }
    h1 { font-size: 1.6rem }
    p { line-height: 1.6; overflow-wrap: anywhere }
    form { display: grid; gap: .75rem }
    input, button, a.action { box-sizing: border-box; font: inherit; border-radius: .5rem; padding: .7rem }
    input { width: 100%; border: 1px solid #777; background: #222; color: inherit }
    button, a.action { display: inline-block; justify-self: start; background: #b9ea83; color: #17200f; border: 0; text-decoration: none; cursor: pointer }
    a { color: #b9ea83 }
  </style>
</head>
<body><main><h1>${escape(title)}</h1>${body}</main></body>
</html>`);
}

function failure(response: Response, error: unknown) {
  if (!(error instanceof BusinessError)) throw error;
  html(
    response,
    error.status,
    'Steam 绑定未完成',
    `<p>${escape(error.message)}</p><a href="${escape(steamBindingPage())}">返回 Steam 绑定页</a>`,
  );
}

@Public()
@Controller(steamBindingRoute)
export class SteamBindingController {
  constructor(
    @Inject(SteamPlayerBindingService) private readonly bindings: SteamPlayerBindingService,
  ) {}

  @Get() async begin(@Query('state') state: unknown, @Res() response: Response) {
    if (state === undefined) {
      html(
        response,
        200,
        '绑定 Steam',
        `<p>在配置了群指令的 QQ 群 @机器人，发送绑定指令和你的 SteamID，获取验证编号。</p>
<form method="get" action="${escape(steamBindingPage())}">
  <label for="state">验证编号</label>
  <input id="state" name="state" maxlength="36" required autocomplete="off" spellcheck="false">
  <button type="submit">继续</button>
</form>`,
      );
      return;
    }
    try {
      const binding = await this.bindings.begin(typeof state === 'string' ? state.trim() : '');
      const nickname = binding.nickname ? ` · ${escape(binding.nickname)}` : '';
      html(
        response,
        200,
        '确认绑定 Steam',
        `<p>QQ 群 ${escape(binding.group)}${nickname}</p>
<p>SteamID ${escape(binding.steamId)}</p>
<p>请确认这是你在 QQ 群发起的绑定，然后登录该 Steam 账号。</p>
<a class="action" href="${escape(binding.login)}">前往 Steam 登录</a>`,
      );
    } catch (error) {
      failure(response, error);
    }
  }

  @Get('callback') async complete(
    @Query() query: Record<string, unknown>,
    @Res() response: Response,
  ) {
    try {
      const steamId = await this.bindings.complete(
        typeof query.state === 'string' ? query.state : '',
        query,
      );
      html(
        response,
        200,
        '绑定成功',
        `<p>SteamID ${escape(steamId)} 已绑定。现在可以在游戏内和 QQ 群使用指令。</p>`,
      );
    } catch (error) {
      failure(response, error);
    }
  }
}
