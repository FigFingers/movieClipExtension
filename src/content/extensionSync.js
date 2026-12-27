import {
  STORAGE_KEYS,
  storageGet,
  normalizePendingClips,
} from './../shared/storage.js';
import {
  isValidExtensionAuthToken,
  isValidExtensionInstanceId,
} from './../shared/authValidation.js';

// このモジュールは content script 専用。サイト API への fetch(同期・トークンリフレッシュ)は
// background(src/background/sync.js, tokenRefresh.js)が担う。content の fetch はページ
// オリジンの CORS に従いサイト API に弾かれるため、ここに fetch を戻してはならない。

export { STORAGE_KEYS };

function createUuid() {
  return crypto.randomUUID();
}

function firstPresent(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

function nullableString(value) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeNumber(value, fieldName) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) {
    throw new Error(`Invalid clip ${fieldName}: ${value}`);
  }
  return numberValue;
}

function normalizeUrl(value) {
  const rawUrl = firstPresent(value, location.href);
  if (!rawUrl) {
    throw new Error('Clip url is required');
  }
  return new URL(String(rawUrl), location.origin).href;
}

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

export async function getOrCreateExtensionInstanceId() {
  const stored = await storageGet([STORAGE_KEYS.extensionInstanceId]);
  const existingId = stored[STORAGE_KEYS.extensionInstanceId];
  if (isValidExtensionInstanceId(existingId)) {
    return existingId;
  }

  // 生成は background に一本化する。auth-status 経路と port 経路がそれぞれ空 storage を
  // 読んで別 UUID を作ると instanceId 不一致でトークンが拒否されるため、ここでは自前生成
  // せず background の直列化された生成器から取得する。
  const response = await sendRuntimeMessage({ type: 'GET_OR_CREATE_INSTANCE_ID' });
  if (response?.ok && isValidExtensionInstanceId(response.extensionInstanceId)) {
    return response.extensionInstanceId;
  }
  throw new Error(response?.message || 'Failed to obtain extensionInstanceId');
}

export async function getExtensionConnectionState() {
  const extensionInstanceId = await getOrCreateExtensionInstanceId();
  const stored = await storageGet([
    STORAGE_KEYS.extensionAuthToken,
    STORAGE_KEYS.extensionLinked,
    STORAGE_KEYS.lastSyncAt,
    STORAGE_KEYS.pendingClips,
  ]);
  const storedAuthToken = stored[STORAGE_KEYS.extensionAuthToken];
  const extensionAuthToken = isValidExtensionAuthToken(storedAuthToken)
    ? storedAuthToken
    : null;

  return {
    extensionInstanceId,
    extensionAuthToken,
    extensionLinked: Boolean(extensionAuthToken && stored[STORAGE_KEYS.extensionLinked]),
    lastSyncAt: stored[STORAGE_KEYS.lastSyncAt] || null,
    pendingClips: normalizePendingClips(stored[STORAGE_KEYS.pendingClips]),
  };
}

export async function saveExtensionAuthToken(extensionInstanceId, extensionAuthToken, expiresAt) {
  const result = await sendRuntimeMessage({
    type: 'SAVE_EXTENSION_AUTH_TOKEN',
    extensionInstanceId,
    extensionAuthToken,
    expiresAt,
  });
  return Boolean(result?.ok);
}

export function toExtensionClipPayload(clip) {
  const startTimeValue = firstPresent(clip?.startTime, clip?.StartTime);
  const endTimeValue = firstPresent(clip?.endTime, clip?.EndTime);
  const clientItemId = firstPresent(clip?.clientItemId, clip?.localClientItemId) || createUuid();

  return {
    clientItemId: String(clientItemId),
    title: nullableString(clip?.title),
    url: normalizeUrl(firstPresent(clip?.url, clip?.URL)),
    startTime: normalizeNumber(startTimeValue, 'startTime'),
    endTime: normalizeNumber(endTimeValue, 'endTime'),
    service: nullableString(clip?.service),
    clipName: nullableString(clip?.clipName),
    epnumber: nullableString(clip?.epnumber),
    createdAt: clip?.createdAt || new Date().toISOString(),
  };
}

export async function enqueueClip(clip) {
  const normalizedClip = toExtensionClipPayload(clip);
  const result = await sendRuntimeMessage({
    type: 'ENQUEUE_PENDING_CLIP',
    clip: normalizedClip,
  });
  if (!result?.ok) {
    throw new Error(result?.message || result?.reason || 'Failed to enqueue clip');
  }

  return normalizedClip;
}

export async function syncPendingQueue(options = {}) {
  // 実処理は background。SW 停止直後などで応答が取れなくても、クリップは storage の
  // pendingClips に残っており alarm/次回同期で再送されるため、失敗として握りつぶす。
  try {
    return await sendRuntimeMessage({ type: 'SYNC_PENDING_CLIPS', options });
  } catch (error) {
    console.warn('[extension-sync] sync request to background failed', {
      message: error?.message,
    });
    return { ok: false, queued: true, reason: 'background_unavailable' };
  }
}

export async function handleExtensionAuthStatusRequest(message, targetOrigin = window.location.origin) {
  const state = await getExtensionConnectionState();
  const response = {
    type: 'EXTENSION_AUTH_STATUS',
    requestId: message?.requestId,
    // loggedIn は互換用フィールド。実態は「連携トークンを保持しているか」なので、
    // 新しい読み手は linked を参照すること。
    loggedIn: Boolean(state.extensionAuthToken),
    linked: state.extensionLinked,
    extensionInstanceId: state.extensionInstanceId,
  };

  window.postMessage(response, targetOrigin);
  return response;
}

export async function handleExtensionLinkWithAuthToken(message) {
  const saved = await saveExtensionAuthToken(
    message?.extensionInstanceId,
    message?.token ?? message?.extensionAuthToken,
    message?.expiresAt
  );

  if (saved) {
    await syncPendingQueue();
  }

  return { ok: saved };
}

export async function handleExtensionUnlinked(message) {
  // 進行中のトークン交換・更新の結果も捨てられるよう、instanceId の照合と破棄は background が行う。
  const result = await sendRuntimeMessage({
    type: 'UNLINK_EXTENSION',
    extensionInstanceId: message?.extensionInstanceId,
  });
  if (!result?.ok) {
    console.warn('[extension-sync] unlink was not applied', { reason: result?.reason });
    return result ?? { ok: false };
  }

  console.log('[extension-sync] cleared auth state after unlink');
  return result;
}
