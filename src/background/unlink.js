import {
  STORAGE_KEYS,
  clearExtensionAuthState,
  storageGet,
} from './../shared/storage.js';
import { isValidExtensionInstanceId } from '../shared/authValidation.js';

export const UNLINK_EXTENSION = 'UNLINK_EXTENSION';

// 解除のたびに進める番号。通信の開始時と保存の直前で比べ、解除前に始めた通信の結果を捨てる。
// SW が止まれば進行中の通信も消えるため storage には持たない。401 による破棄では進めない
// （旧トークンの 401 で、進行中の再連携まで捨ててしまうため）。
let authGeneration = 0;

export function getAuthGeneration() {
  return authGeneration;
}

// runExclusive では待たない。進行中の通信が終わるまで連携済みのまま残るため。
export async function unlinkExtension(message) {
  const stored = await storageGet([STORAGE_KEYS.extensionInstanceId]);
  const extensionInstanceId = stored[STORAGE_KEYS.extensionInstanceId];
  if (!isValidExtensionInstanceId(extensionInstanceId) || message?.extensionInstanceId !== extensionInstanceId) {
    return { ok: false, reason: 'instance_mismatch' };
  }

  authGeneration += 1;
  await clearExtensionAuthState();
  return { ok: true };
}
