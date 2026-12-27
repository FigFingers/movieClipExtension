import {
  enqueueClip,
  syncPendingQueue,
} from './extensionSync.js';

import { openMemoSidebar as renderMemoSidebar } from './memoSidebar.js';
export { MEMO_SIDEBAR_ID, CLOSE_COMMENT_PANEL_EVENT, closeMemoSidebar, requestCloseCommentPanel } from './memoSidebar.js';
export { formatSeconds } from '../util/time.js';
export const AUTO_NAVIGATION_KEY = 'extAutoNavigation';
export const AUTO_NAVIGATION_TTL_MS = 15000;

export function detectService(host = window.location.hostname) {
  if (host.includes('netflix.com')) return 'Netflix';
  if (host.includes('primevideo.com')) return 'Prime Video';
  if (host.includes('youtube.com')) return 'YouTube';
  // サイト側 VOD 名(prisma seed: name "Disney+")と一致させる。'DisneyPlus' だと
  // findActiveIdByLookup が code/name/alias いずれにも一致せず 404 になる。
  if (host.includes('disneyplus.com')) return 'Disney+';
  if (host.includes('hulu.jp') || host.includes('hulu.com')) return 'Hulu';
  return 'Unknown';
}

// Netflix のタイトル要素は文字間に U+FEFF / U+200B が挿入されることがある
export function cleanTitleText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\uFEFF\u200B]/g, '').trim();
}

// メモ欄の初期値。エピソードタイトルが取れない動画では作品名だけを返す
export function buildClipName(seriesTitle, episodeTitle) {
  const series = cleanTitleText(seriesTitle);
  const episode = cleanTitleText(episodeTitle);
  if (series && episode) return `${series}｜${episode}`;
  return series || episode;
}

export function decideClipTransition(currentUrl, nextUrl) {
  return currentUrl === nextUrl ? 'seek' : 'navigate';
}

export async function handleClipTransition({ currentUrl, nextUrl, onSameUrl, onDifferentUrl }) {
  const action = decideClipTransition(currentUrl, nextUrl);
  if (action === 'seek') {
    return onSameUrl?.();
  }
  return onDifferentUrl?.();
}

export async function requestSeek({ service = detectService(), seconds, adapter, videoElement }) {
  const targetSeconds = Number(seconds);
  if (!Number.isFinite(targetSeconds)) {
    throw new Error(`Invalid seek seconds: ${seconds}`);
  }

  if (service === 'Netflix') {
    return chrome.runtime.sendMessage({ type: 'seek', sec: targetSeconds });
  }

  if (adapter?.seek) {
    adapter.seek(targetSeconds);
    return { ok: true };
  }

  if (videoElement) {
    videoElement.currentTime = targetSeconds;
    videoElement.play?.();
    return { ok: true };
  }

  console.warn(`[Seek] No handler for service: ${service}`);
  return { ok: false };
}

export async function sendData(dataToSend) {
  const queuedClip = await enqueueClip(dataToSend);
  // 保存完了は永続キューへの書込み。ネットワーク待ちで入力パネルを塞がない。
  void syncPendingQueue({ openLoginIfMissingToken: true });
  return {
    ok: true,
    queued: true,
    clientItemId: queuedClip.clientItemId,
  };
}

export function openMemoSidebar(options) {
  return renderMemoSidebar({
    ...options,
    data: {
      ...options.data,
      clientItemId: options.data?.clientItemId || crypto.randomUUID(),
      createdAt: options.data?.createdAt || new Date().toISOString(),
    },
    onSave: options.onSave || sendData,
  });
}

function readAutoNavigationMarker() {
  try {
    const rawMarker = globalThis.sessionStorage?.getItem(AUTO_NAVIGATION_KEY);
    if (!rawMarker) return null;
    const marker = JSON.parse(rawMarker);
    if (!marker || typeof marker !== 'object') return null;
    return marker;
  } catch {
    return null;
  }
}

export function markAutoNavigation({
  ownerNonce,
  expectedRoute,
  reason = 'auto',
  now = Date.now(),
} = {}) {
  clearAutoNavigation();
  if (
    typeof ownerNonce !== 'string' ||
    ownerNonce.length < 8 ||
    typeof expectedRoute !== 'string' ||
    expectedRoute.length === 0 ||
    !Number.isFinite(now)
  ) {
    return false;
  }

  try {
    globalThis.sessionStorage?.setItem(
      AUTO_NAVIGATION_KEY,
      JSON.stringify({ ownerNonce, expectedRoute, reason, createdAt: now }),
    );
    return Boolean(globalThis.sessionStorage);
  } catch {
    return false;
  }
}

export function isAutoNavigation({
  ownerNonce,
  expectedRoute,
  maxAgeMs = AUTO_NAVIGATION_TTL_MS,
  now = Date.now(),
} = {}) {
  const marker = readAutoNavigationMarker();
  const age = now - Number(marker?.createdAt);
  return Boolean(
    marker &&
      typeof ownerNonce === 'string' &&
      marker.ownerNonce === ownerNonce &&
      typeof expectedRoute === 'string' &&
      marker.expectedRoute === expectedRoute &&
      Number.isFinite(maxAgeMs) &&
      maxAgeMs >= 0 &&
      Number.isFinite(age) &&
      age >= 0 &&
      age <= maxAgeMs
  );
}

export function clearAutoNavigation() {
  try {
    globalThis.sessionStorage?.removeItem(AUTO_NAVIGATION_KEY);
  } catch {
    // バックグラウンド側の所有権検査により、事前登録されていない遷移先は引き続き拒否される。
  }
}

export function consumeAutoNavigation(options) {
  const matched = isAutoNavigation(options);
  clearAutoNavigation();
  return matched;
}

export function handleOwnedPlaybackRouteChange({
  ownerNonce,
  currentRoute,
  nextRoute,
  onAutoNavigation,
  onManualNavigation,
}) {
  if (!ownerNonce || nextRoute === currentRoute) return 'unchanged';
  if (consumeAutoNavigation({ ownerNonce, expectedRoute: nextRoute })) {
    onAutoNavigation?.(nextRoute);
    return 'auto';
  }
  onManualNavigation?.();
  return 'manual';
}

export function createElementWait(
  selector,
  {
    documentRef = globalThis.document,
    MutationObserverConstructor = globalThis.MutationObserver,
  } = {},
) {
  let observer = null;
  let settled = false;
  let resolveWait;
  const finish = (element) => {
    if (settled) return;
    settled = true;
    observer?.disconnect();
    resolveWait(element);
  };
  const promise = new Promise((resolve) => {
    resolveWait = resolve;
    const existing = documentRef?.querySelector?.(selector);
    if (existing) {
      finish(existing);
      return;
    }
    if (!documentRef?.body || typeof MutationObserverConstructor !== 'function') {
      finish(null);
      return;
    }
    observer = new MutationObserverConstructor(() => {
      const element = documentRef.querySelector(selector);
      if (element) finish(element);
    });
    observer.observe(documentRef.body, { childList: true, subtree: true });
  });
  return {
    promise,
    cancel: () => finish(null),
  };
}

// === タブ可視性に応じた拡張 UI の表示制御 ===
// 動画タブが裏に回った（document.hidden）ら拡張ボタンを隠し、戻ったら opacity の
// トランジションでフェードインさせる。対象は markExtUi で EXT_UI_CLASS を付けた要素。
// 状態は <html> の class で持たせて CSS 一括制御するため、タブが隠れている間に
// 再注入されたボタンにも自動で効く。
export const EXT_UI_CLASS = 'dext-ext-ui';
const TAB_HIDDEN_CLASS = 'dext-tab-hidden';
const VISIBILITY_STYLE_ID = 'dext-visibility-style';

export function markExtUi(element) {
  element?.classList.add(EXT_UI_CLASS);
  return element;
}

function ensureVisibilityStyle() {
  if (document.getElementById(VISIBILITY_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = VISIBILITY_STYLE_ID;
  style.textContent = `
    .${EXT_UI_CLASS} { transition: opacity .3s ease; }
    .${TAB_HIDDEN_CLASS} .${EXT_UI_CLASS} { opacity: 0; pointer-events: none; }
  `;
  (document.head || document.documentElement).appendChild(style);
}

export function startTabVisibilityToggle() {
  ensureVisibilityStyle();
  const apply = () =>
    document.documentElement.classList.toggle(TAB_HIDDEN_CLASS, document.hidden);
  apply();
  document.addEventListener('visibilitychange', apply);
}
