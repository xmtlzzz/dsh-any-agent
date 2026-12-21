/**
 * 回合失败时的路由提示（纯逻辑，零外部依赖）。
 *
 * 目标：当回合因 HTTP 401/402 鉴权或余额错误快速失败时，把本机 profile 里
 * **其他可用路由的名称**告诉调用方，引导它切换路由重试。只暴露路由名称，
 * 绝不包含密钥、token 或 URL。
 */

import { L } from './lang.mjs';
import { inspectProfile } from './bootstrap.mjs';

const AUTH_BILLING_PATTERNS = [
  /\bpayment[\s_-]+required\b/i,
  /\binsufficient[\s_-]?(?:balance|quota|credits?|funds)\b/i,
  /\bunauthorized\b/i,
  /\binvalid[\s_-]?api[\s_-]?key\b/i,
  /\bapi[\s_-]?key[\s_-]+(?:is[\s_-]+)?(?:invalid|missing|required|expired)\b/i,
  /\b(?:invalid|missing|expired)[\s_-]+(?:api[\s_-]?key|token|credentials?)\b/i,
  /\bauthentication[\s_-]+(?:failed|required|error)\b/i,
  /余额不足|配额不足|欠费|鉴权失败|认证失败/,
];

/** 401/402 必须带 HTTP/status/code 等上下文，避免把普通行号或退出码当成鉴权错误。 */
const STATUS_401_402_CONTEXT = /\b(?:http(?:\/\d+(?:\.\d+)?)?|http[_-]?status|status(?:[\s_-]*code)?|response(?:[\s_-]*code)?|(?<!\bexit\s)code)\b[\s:=#/"'`-]*(?:401|402)\b/i;

/**
 * 错误文本是否属于 HTTP 401/402 鉴权或欠费错误。
 * @param {unknown} text
 */
export function isRouteAuthOrBillingError(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (AUTH_BILLING_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return STATUS_401_402_CONTEXT.test(text);
}

/** 只保留可安全展示为路由名的片段（排除 URL、凭据样式与换行）。 */
function cleanRouteName(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s || s.length > 80) return null;
  if (/[\s\r\n\0]/.test(s) || /:\/\//.test(s) || /[?&=@]/.test(s)) return null;
  if (/^(?:sk-|gh[pous]_|github_pat_|xox[baprs]-|AIza|AKIA|Bearer[\s_-])/i.test(s)) return null;
  return s;
}

/**
 * 构造路由切换提示；没有可用路由或读取 profile 失败时返回 null。
 *
 * @param {{
 *   error?: unknown,
 *   profile?: string | null,
 *   failedProvider?: string | null,
 *   inspectProfileFn?: (profile: any) => any,
 * }} [options]
 * @returns {string | null}
 */
export function buildRouteFailureHint({
  error: _error = undefined,
  profile = undefined,
  failedProvider = null,
  inspectProfileFn = inspectProfile,
} = {}) {
  let info;
  try {
    info = inspectProfileFn(profile);
  } catch {
    return null;
  }
  if (!info || typeof info !== 'object') return null;

  /** @type {string[]} */
  const routes = [];
  const seen = new Set();
  for (const raw of Array.isArray(info.routes) ? info.routes : []) {
    const route = cleanRouteName(raw);
    if (!route || seen.has(route)) continue;
    seen.add(route);
    routes.push(route);
  }
  if (!routes.length) return null;

  const defaultProvider = typeof info.agent_default_model?.provider === 'string'
    ? info.agent_default_model.provider.trim()
    : '';
  const current = (typeof failedProvider === 'string' && failedProvider.trim())
    ? failedProvider.trim()
    : defaultProvider || null;
  const others = current ? routes.filter((route) => route !== current) : routes;
  const listed = others.length ? others : routes;
  const list = listed.join(', ');

  if (others.length === 0 && current) {
    return L(
      `本轮命中鉴权或余额错误（HTTP 401/402）。profile 中目前仅配置了当前路由 [${list}]；` +
        '请检查该路由的凭据或余额，或在 cordis.patch.yml 中新增其他路由后重试。',
      `This turn hit an authentication or billing error (HTTP 401/402). Only the current route [${list}] is configured in the profile; ` +
        'check its credentials or balance, or add another route in cordis.patch.yml and retry.',
    );
  }

  return L(
    `本轮命中鉴权或余额错误（HTTP 401/402）。profile 中可用的其他路由: [${list}]；` +
      '可通过 dsh_start(provider="<路由名>", model="<模型名>") 切换，或修改 cordis.patch.yml 后重试。',
    `This turn hit an authentication or billing error (HTTP 401/402). Other routes available in the profile: [${list}]. ` +
      'Switch with dsh_start(provider="<route>", model="<model>") or edit cordis.patch.yml and retry.',
  );
}
