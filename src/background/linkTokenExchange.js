import { getApiEndpoint, SITE_ORIGIN } from './../api.js';
import {
  STORAGE_KEYS,
  storageGet,
} from './../shared/storage.js';
import {
  isValidExtensionAuthToken as isValidOpaqueToken,
  isValidExtensionInstanceId as isValidInstanceId,
} from '../shared/authValidation.js';
import { saveExtensionAuthTokenInBackground } from './authState.js';
import { syncPendingQueue } from './sync.js';
import { getAuthGeneration } from './unlink.js';

// 90 日の拡張用トークンは background だけが受け取り、画面と content script には linkToken だけを通す。
export const LINK_WITH_LINK_TOKEN = 'LINK_WITH_LINK_TOKEN';

const LINK_REQUEST_TIMEOUT_MS = 15 * 1000;
// instance_mismatch にするとサイトが自動で連携し直し、解除が取り消されるため理由を分ける。
const UNLINKED_DURING_EXCHANGE = 'unlinked_during_exchange';
const SITE_ORIGINS = new Set([
  SITE_ORIGIN,
  SITE_ORIGIN.replace('//localhost', '//127.0.0.1'),
]);

export { isValidOpaqueToken, isValidInstanceId };

// サイトのページで動く content script からの要求だけを受ける（Netflix 等のタブや拡張ページは拒否）。
export function isSiteSender(sender) {
  const source = sender?.origin || sender?.url;
  if (typeof source !== 'string') return false;
  try {
    return SITE_ORIGINS.has(new URL(source).origin);
  } catch {
    return false;
  }
}

export function getLinkFailureReason(status, body) {
  if (status === 400 && body?.code === 'LINK_TOKEN_EXPIRED') return 'link_token_expired';
  if (status === 400) return 'invalid_request';
  if (status === 401) return 'link_token_invalid';
  if (status === 403) return 'origin_not_allowed';
  if (status === 409) return 'link_token_used';
  return 'link_failed';
}

export function saveLinkedAuthToken(input) {
  return saveExtensionAuthTokenInBackground(input, input.authGeneration);
}

async function postLinkRequest(fetchImpl, payload, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(getApiEndpoint('extension/link'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

export async function exchangeLinkToken(message, {
  fetchImpl = globalThis.fetch,
  saveAuthToken = saveLinkedAuthToken,
  afterLinked = () => syncPendingQueue(),
  timeoutMs = LINK_REQUEST_TIMEOUT_MS,
  authGeneration = getAuthGeneration(),
} = {}) {
  const linkToken = message?.linkToken;
  if (!isValidOpaqueToken(linkToken)) {
    return { ok: false, reason: 'invalid_link_token' };
  }

  // サーバーへ送る ID は background が持つ値に限る。画面の値と違えば linkToken を使わない。
  const stored = await storageGet([STORAGE_KEYS.extensionInstanceId]);
  const extensionInstanceId = stored[STORAGE_KEYS.extensionInstanceId];
  if (!isValidInstanceId(extensionInstanceId) || message?.extensionInstanceId !== extensionInstanceId) {
    return { ok: false, reason: 'instance_mismatch' };
  }
  if (authGeneration !== getAuthGeneration()) {
    return { ok: false, reason: UNLINKED_DURING_EXCHANGE };
  }

  let result;
  try {
    result = await postLinkRequest(fetchImpl, { extensionInstanceId, linkToken }, timeoutMs);
  } catch (error) {
    return { ok: false, reason: error?.name === 'AbortError' ? 'timeout' : 'network_error' };
  }

  if (!result.ok) {
    return {
      ok: false,
      reason: getLinkFailureReason(result.status, result.body),
      status: result.status,
    };
  }
  if (result.body?.ok !== true || !isValidOpaqueToken(result.body?.extensionAuthToken)) {
    return { ok: false, reason: 'invalid_response', status: result.status };
  }

  const saved = await saveAuthToken({
    extensionInstanceId,
    extensionAuthToken: result.body.extensionAuthToken,
    expiresAt: result.body.expiresAt,
    authGeneration,
  });
  if (!saved?.ok) {
    return { ok: false, reason: saved?.reason || 'save_failed' };
  }

  // 連携前に貯まったクリップを送る。画面への応答はこの完了を待たない。
  Promise.resolve().then(afterLinked).catch(() => {});
  return { ok: true, linked: true };
}

// 並行すると古い応答が後から保存され、無効なトークンが残りうるため1件ずつ交換する。
let exchangeTail = Promise.resolve();
function exchangeInOrder(message, deps) {
  // 順番待ちの間の解除も検出できるよう、番号は受け付けた時点で控える。
  const authGeneration = getAuthGeneration();
  const run = exchangeTail.then(() => exchangeLinkToken(message, { ...deps, authGeneration }));
  exchangeTail = run.catch(() => {});
  return run;
}

export function handleLinkTokenMessage(message, sender, deps) {
  if (message?.type !== LINK_WITH_LINK_TOKEN) return null;
  if (!isSiteSender(sender)) {
    return Promise.resolve({ ok: false, reason: 'forbidden' });
  }
  return exchangeInOrder(message, deps);
}

export function registerLinkTokenExchange(deps) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const pending = handleLinkTokenMessage(message, sender, deps);
    if (!pending) return;

    pending
      .then((result) => {
        if (!result?.ok) {
          console.warn('[extension-link] link token exchange failed', {
            reason: result?.reason,
            status: result?.status ?? null,
          });
        }
        sendResponse(result);
      })
      .catch((error) => sendResponse({
        ok: false,
        reason: 'link_error',
        message: error?.message,
      }));
    return true;
  });
}
