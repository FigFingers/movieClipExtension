import {
  STORAGE_KEYS,
  storageGet,
  storageRemove,
  storageSet,
} from './../shared/storage.js';
import {
  isValidExtensionAuthToken,
  isValidExtensionInstanceId,
  normalizeExtensionTokenExpiry,
} from './../shared/authValidation.js';
import { getAuthGeneration } from './unlink.js';
import { runExclusive } from './authMutex.js';

async function performSaveExtensionAuthToken({
  extensionInstanceId,
  extensionAuthToken,
  expiresAt,
}, authGeneration) {
  const stored = await storageGet([STORAGE_KEYS.extensionInstanceId]);
  const currentInstanceId = stored[STORAGE_KEYS.extensionInstanceId];
  if (
    !isValidExtensionInstanceId(currentInstanceId)
    || !isValidExtensionInstanceId(extensionInstanceId)
    || extensionInstanceId !== currentInstanceId
  ) {
    console.warn('[extension-sync] ignored auth token for mismatched extensionInstanceId');
    return { ok: false, reason: 'instance_mismatch' };
  }

  if (!isValidExtensionAuthToken(extensionAuthToken)) {
    console.warn('[extension-sync] ignored invalid auth token');
    return { ok: false, reason: 'invalid_token' };
  }

  // 解除は認証の排他待ちをしないため、キュー投入時と保存直前の世代を照合する。
  if (authGeneration !== getAuthGeneration()) {
    return { ok: false, reason: 'unlinked_during_exchange' };
  }

  await storageSet({
    [STORAGE_KEYS.extensionAuthToken]: extensionAuthToken,
    [STORAGE_KEYS.extensionTokenExpiresAt]: normalizeExtensionTokenExpiry(expiresAt),
    [STORAGE_KEYS.extensionLinked]: true,
  });
  await storageRemove([STORAGE_KEYS.extensionTokenRefreshBackoff]);
  return { ok: true };
}

/**
 * Persist a token received by the site bridge under the same mutex used by
 * comments, sync, and token refresh. This makes a 401 clear and a re-link
 * operation ordered rather than relying on a non-atomic storage CAS.
 */
export function saveExtensionAuthTokenInBackground(input, authGeneration = getAuthGeneration()) {
  return runExclusive(() => performSaveExtensionAuthToken(input || {}, authGeneration));
}
