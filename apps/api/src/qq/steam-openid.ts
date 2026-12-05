import { BusinessError, appOrigin } from '@/infrastructure';

const steamEndpoint = 'https://steamcommunity.com/openid/login';
const namespace = 'http://specs.openid.net/auth/2.0';
const identifierSelect = `${namespace}/identifier_select`;
const signedFields = [
  'op_endpoint',
  'claimed_id',
  'identity',
  'return_to',
  'response_nonce',
  'assoc_handle',
];
export const steamBindingRoute = 'qq/steam-binding';

export function steamBindingPage(state?: string) {
  const url = new URL(`/api/${steamBindingRoute}`, appOrigin);
  if (state) url.searchParams.set('state', state);
  return url.href;
}

function callbackUrl(state: string) {
  const url = new URL(`/api/${steamBindingRoute}/callback`, appOrigin);
  url.searchParams.set('state', state);
  return url.href;
}

export function steamLoginUrl(state: string) {
  const url = new URL(steamEndpoint);
  url.search = new URLSearchParams({
    'openid.ns': namespace,
    'openid.mode': 'checkid_setup',
    'openid.return_to': callbackUrl(state),
    'openid.realm': `${appOrigin}/`,
    'openid.identity': identifierSelect,
    'openid.claimed_id': identifierSelect,
  }).toString();
  return url.href;
}

export async function verifySteamLogin(
  state: string,
  expectedSteamId: string,
  query: Record<string, unknown>,
) {
  if (query['openid.mode'] === 'cancel')
    throw new BusinessError('STEAM_LOGIN_CANCELLED', 'Steam 登录已取消，可返回重试。');
  const invalid = () =>
    new BusinessError('STEAM_LOGIN_INVALID', 'Steam 登录验证未通过，请重新登录。');
  const assertion = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (!key.startsWith('openid.')) continue;
    if (typeof value !== 'string' || value.length > 2048) throw invalid();
    assertion.set(key, value);
  }
  const signed = new Set(assertion.get('openid.signed')?.split(','));
  const claimed = assertion.get('openid.claimed_id') ?? '';
  const steamId = /^https?:\/\/steamcommunity\.com\/openid\/id\/(765\d{14})$/.exec(claimed)?.[1];
  if (
    assertion.get('openid.ns') !== namespace ||
    assertion.get('openid.mode') !== 'id_res' ||
    assertion.get('openid.op_endpoint') !== steamEndpoint ||
    assertion.get('openid.return_to') !== callbackUrl(state) ||
    assertion.get('openid.identity') !== claimed ||
    !steamId ||
    !assertion.get('openid.sig') ||
    !signedFields.every((field) => signed.has(field) && assertion.get(`openid.${field}`))
  )
    throw invalid();
  if (steamId !== expectedSteamId)
    throw new BusinessError(
      'STEAM_ACCOUNT_MISMATCH',
      '登录的 Steam 账号与群里填写的 SteamID 不一致。',
      403,
    );

  assertion.set('openid.mode', 'check_authentication');
  const unavailable = () =>
    new BusinessError('STEAM_LOGIN_UNAVAILABLE', '暂时连不上 Steam 验证服务，请稍后重试。', 502);
  let result: string;
  try {
    const response = await fetch(steamEndpoint, {
      method: 'POST',
      body: assertion,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw unavailable();
    result = await response.text();
  } catch {
    throw unavailable();
  }
  if (!result.split(/\r?\n/).includes('is_valid:true')) throw invalid();
}
