import { enqueueClip } from './clipQueue.js';
import { getOrCreateInstanceId } from './instanceId.js';
import { saveExtensionAuthTokenInBackground } from './authState.js';
import { isSiteSender } from './linkTokenExchange.js';
import { UNLINK_EXTENSION, unlinkExtension } from './unlink.js';

// Promiseを返したメッセージだけbackgroundが応答する。DOM・Chrome listenerから独立して検証可能。
export function handleStateMessage(message, sender) {
  switch (message?.type) {
    case 'ENQUEUE_CLIP':
      return Promise.resolve().then(() => enqueueClip(message.clip)).then((clip) => ({ ok: true, clip }));
    case 'GET_OR_CREATE_INSTANCE_ID':
      return getOrCreateInstanceId().then((extensionInstanceId) => ({ ok: true, extensionInstanceId }));
    case 'SAVE_EXTENSION_AUTH_TOKEN':
      return isSiteSender(sender) ? saveExtensionAuthTokenInBackground(message) : Promise.resolve({ ok: false, reason: 'forbidden' });
    case UNLINK_EXTENSION:
      return isSiteSender(sender) ? unlinkExtension(message) : Promise.resolve({ ok: false, reason: 'forbidden' });
    default:
      return undefined;
  }
}
