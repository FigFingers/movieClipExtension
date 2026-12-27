import { formatSeconds } from '../util/time.js';

export const MEMO_SIDEBAR_ID = 'nf-memo-sidebar';
export const CLOSE_COMMENT_PANEL_EVENT = 'ext:close-comment-panel';

// 表示中サイドバーの状態。再オープン時に元のプレイヤー幅を引き継ぎつつ、
// 前インスタンスのリスナーを確実に外すためモジュールスコープで保持する。
let activeMemoSession = null;

export function requestCloseCommentPanel() {
  if (typeof window.dispatchEvent !== 'function') return;
  const EventConstructor = globalThis.CustomEvent || globalThis.Event;
  if (typeof EventConstructor !== 'function') return;
  window.dispatchEvent(new EventConstructor(CLOSE_COMMENT_PANEL_EVENT));
}

export function closeMemoSidebar() {
  const session = activeMemoSession;
  if (session) {
    session.close();
    return true;
  }

  const sidebar = document.getElementById(MEMO_SIDEBAR_ID);
  if (!sidebar) return false;

  const originalWidth = sidebar.dataset?.originalPlayerWidth;
  sidebar.remove();
  const player =
    document.querySelector('.watch-video--player-view') ||
    document.querySelector('video')?.parentElement;
  if (player) {
    player.style.width =
      originalWidth === undefined ? '100%' : originalWidth;
  }
  return true;
}

export function openMemoSidebar({
  data = {},
  videoPlayer,
  sidebarPct = 20,
  sidebarTitle = '録画メモ',
  onSave,
  onClose,
}) {
  const player =
    videoPlayer ||
    document.querySelector('.watch-video--player-view') ||
    document.querySelector('video')?.parentElement;
  if (!player) return null;
  const focusTarget = document.activeElement;

  requestCloseCommentPanel();

  // 直前のサイドバーが残っている場合は旧セッションを無効化する。同じプレイヤーなら
  // 最初に開く前の幅を引き継ぎ、別プレイヤーなら旧プレイヤーの幅をここで復元する。
  const previousSession = activeMemoSession;
  if (!previousSession) {
    // Netflix のクリップ一覧など、メモ以外が同じ領域を使っている場合は、
    // そのサイドバーが保存した元幅へ戻してからメモ側の originalWidth を取得する。
    closeMemoSidebar();
  }
  const originalWidth =
    previousSession?.player === player
      ? previousSession.originalWidth
      : player.style.width;
  if (previousSession) {
    previousSession.supersede();
    previousSession.close({ notify: false, restoreFocus: false });
  }
  document.getElementById(MEMO_SIDEBAR_ID)?.remove();

  player.style.transition = 'width .3s';
  player.style.width = `calc(100% - ${sidebarPct}%)`;

  const sb = document.createElement('div');
  sb.id = MEMO_SIDEBAR_ID;
  sb.setAttribute('role', 'dialog');
  sb.setAttribute('aria-modal', 'false');
  sb.setAttribute('aria-labelledby', `${MEMO_SIDEBAR_ID}-title`);
  sb.style.cssText = `
    position:fixed;top:0;right:0;width:${sidebarPct}%;
    height:100%;background:rgba(0,0,0,.85);padding:10px;
    box-sizing:border-box;z-index:9999;display:flex;flex-direction:column;gap:8px;`;

  let removeKeyGuard;
  let removeMountObserver;
  let session;
  let closed = false;
  let superseded = false;

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;justify-content:space-between;align-items:center;';
  const title = document.createElement('strong');
  title.id = `${MEMO_SIDEBAR_ID}-title`;
  title.textContent = sidebarTitle;
  title.style.color = 'white';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', '録画メモを閉じる');
  closeBtn.style.cssText = 'background:red;color:#fff;border:none;cursor:pointer;';
  const closeSidebar = ({ notify = true, restoreFocus = true } = {}) => {
    if (closed) return;
    closed = true;
    removeKeyGuard?.();
    removeMountObserver?.();
    // 保存完了が遅れても、現在表示中のセッションだけがプレイヤー幅を変更できる。
    if (activeMemoSession === session) {
      activeMemoSession = null;
      player.style.width = originalWidth;
    }
    sb.remove();
    if (notify) onClose?.();
    if (restoreFocus && focusTarget?.isConnected) {
      focusTarget.focus?.();
    }
  };
  closeBtn.onclick = closeSidebar;
  header.append(title, closeBtn);
  sb.appendChild(header);

  const infoBox = document.createElement('div');
  infoBox.style.fontSize = '12px';
  infoBox.style.color = 'white';
  const start = Math.floor(data?.StartTime || 0);
  const end = Math.floor(data?.EndTime || 0);
  // ページ由来の文字列を扱うため innerHTML は使わない (refs #96)
  const infoRows = [
    ['タイトル', data?.title || '(不明)'],
    ['エピソード', data?.epnumber || '-'],
    ['サービス', data?.service || '-'],
    ['開始', formatSeconds(start)],
    ['終了', formatSeconds(end)],
    ['URL', data?.URL || location.href],
  ];
  for (const [label, value] of infoRows) {
    const row = document.createElement('div');
    const labelEl = document.createElement('b');
    labelEl.textContent = `${label}:`;
    row.append(labelEl, ` ${value}`);
    infoBox.appendChild(row);
  }
  sb.appendChild(infoBox);

  const nameLabel = document.createElement('label');
  nameLabel.style.cssText = 'font-size:12px;color:#fff;';
  nameLabel.textContent = '名前:';
  const nameInput = document.createElement('input');
  // 親 label の color:#fff を継承して白背景に埋もれるため色を明示する。
  nameInput.style.cssText =
    'width:100%;margin-top:4px;padding:4px 6px;box-sizing:border-box;color:#000;background:#fff;border:1px solid #ccc;border-radius:3px;';
  nameInput.value = data?.clipName || '';
  nameLabel.appendChild(nameInput);
  sb.appendChild(nameLabel);

  // 二重送信防止（Enter リピート・保存連打・Enter/click 競合）。
  let submitting = false;
  const submit = () => {
    if (submitting || closed || superseded) return;
    submitting = true;
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    saveStatus.textContent = '';
    saveStatus.hidden = true;
    nameInput.disabled = true;
    const enriched = {
      ...data,
      clipName: nameInput.value.trim(),
    };
    return Promise.resolve()
      .then(() => onSave(enriched))
      .then((result) => {
        // キューに永続化できた場合は、同期待ちでも再保存しない。
        if (result?.ok === false && result?.queued !== true) {
          throw new Error('Save was rejected');
        }
        // 再オープンで置き換えられた旧セッションは、新しい入力中の再生状態に触れない。
        if (
          !closed &&
          !superseded &&
          (!activeMemoSession || activeMemoSession === session)
        ) {
          // 再生の拒否を保存失敗として扱わない。
          try {
            Promise.resolve(videoPlayer?.play?.()).catch(() => {});
          } catch {
            // プレイヤーが取り外されても保存は完了している。
          }
        }
        closeSidebar();
      })
      .catch(() => {
        if (closed || superseded) return;
        submitting = false;
        saveBtn.disabled = false;
        saveBtn.textContent = '保存';
        nameInput.disabled = false;
        saveStatus.hidden = false;
        saveStatus.textContent = '保存できませんでした。入力は保持されています。もう一度お試しください。';
        nameInput.focus();
      });
  };

  // パネル内キーはサイトへ渡さず入力欄で処理。Enter で保存（IME 変換確定・リピート除外）。
  const onPanelKey = (e) => {
    if (!sb.contains(e.target)) return;
    if (e.type === 'keydown' && e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      closeSidebar();
    } else if (
      e.target === nameInput &&
      e.type === 'keydown' &&
      e.key === 'Enter' &&
      !e.isComposing &&
      !e.repeat
    ) {
      e.preventDefault();
      submit();
    }
    if (typeof e.stopImmediatePropagation === 'function') {
      e.stopImmediatePropagation();
    } else {
      e.stopPropagation();
    }
  };
  const keyTypes = ['keydown', 'keyup', 'keypress'];
  for (const type of keyTypes) {
    window.addEventListener(type, onPanelKey, true);
  }

  // サイトがプレイヤーへフォーカスを引き戻すため、外れたら入力欄へ戻す（凍結防止の上限つき）。
  let refocusBudget = 30;
  let refocusWindowStart = 0;
  const keepFocusInPanel = () => {
    if (sb.contains(document.activeElement)) return;
    const now = Date.now();
    if (now - refocusWindowStart > 1000) {
      refocusWindowStart = now;
      refocusBudget = 30;
    }
    if (refocusBudget <= 0) return;
    refocusBudget -= 1;
    nameInput.focus();
  };
  document.addEventListener('focusin', keepFocusInPanel, true);

  removeKeyGuard = () => {
    for (const type of keyTypes) {
      window.removeEventListener(type, onPanelKey, true);
    }
    document.removeEventListener('focusin', keepFocusInPanel, true);
  };

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.textContent = '保存';
  saveBtn.style.cssText = 'background:#00c853;border:none;color:#fff;padding:6px;cursor:pointer;';
  saveBtn.onclick = submit;
  sb.appendChild(saveBtn);

  const saveStatus = document.createElement('div');
  saveStatus.setAttribute('role', 'alert');
  saveStatus.hidden = true;
  saveStatus.style.cssText = 'font-size:12px;color:#fff;';
  sb.appendChild(saveStatus);

  document.body.appendChild(sb);

  session = {
    sidebar: sb,
    player,
    originalWidth,
    teardown: removeKeyGuard,
    close: closeSidebar,
    supersede: () => {
      superseded = true;
    },
  };
  activeMemoSession = session;

  const MutationObserverConstructor = globalThis.MutationObserver;
  const observationRoot = document.documentElement || document.body;
  if (
    typeof MutationObserverConstructor === 'function' &&
    observationRoot
  ) {
    const mountObserver = new MutationObserverConstructor(() => {
      if (!closed && !sb.isConnected) {
        closeSidebar({ restoreFocus: false });
      }
    });
    mountObserver.observe(observationRoot, { childList: true, subtree: true });
    removeMountObserver = () => mountObserver.disconnect();
  }

  nameInput.focus();
  nameInput.select();

  return sb;
}
