import assert from 'node:assert/strict';
import test from 'node:test';

let moduleSequence = 0;

class FakeEventTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(event) {
    for (const listener of this.listeners.get(event.type) || []) {
      listener(event);
    }
  }

  dispatchEvent(event) {
    this.dispatch(event);
    return true;
  }
}

class FakeMutationObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.connected = false;
    FakeMutationObserver.instances.push(this);
  }

  observe() {
    this.connected = true;
  }

  disconnect() {
    this.connected = false;
  }

  trigger() {
    if (this.connected) this.callback([]);
  }
}

class FakeElement extends FakeEventTarget {
  constructor(tagName, ownerDocument) {
    super();
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.style = {
      cssText: '',
      transition: '',
      width: '',
    };
    this.dataset = {};
    this.attributes = new Map();
    this.className = '';
    this.id = '';
    this.textContent = '';
    this.value = '';
    this.onclick = null;
  }

  get isConnected() {
    return (
      this === this.ownerDocument.body ||
      this.parentElement?.isConnected === true
    );
  }

  append(...children) {
    for (const child of children) {
      if (child instanceof FakeElement) this.appendChild(child);
    }
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  contains(target) {
    return target === this || this.children.some((child) => child.contains(target));
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  focus() {
    this.ownerDocument.activeElement = this;
    this.ownerDocument.dispatch({ type: 'focusin', target: this });
  }

  select() {}

  remove() {
    if (!this.parentElement) return;
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }
}

class FakeDocument extends FakeEventTarget {
  constructor() {
    super();
    this.body = new FakeElement('body', this);
    this.activeElement = this.body;
  }

  createElement(tagName) {
    return new FakeElement(tagName, this);
  }

  getElementById(id) {
    const visit = (element) => {
      if (element.id === id) return element;
      for (const child of element.children) {
        const match = visit(child);
        if (match) return match;
      }
      return null;
    };
    return visit(this.body);
  }

  querySelector(selector) {
    const visit = (element) => {
      if (
        selector.startsWith('.') &&
        element.className.split(/\s+/).includes(selector.slice(1))
      ) {
        return element;
      }
      if (selector === element.tagName.toLowerCase()) return element;
      for (const child of element.children) {
        const match = visit(child);
        if (match) return match;
      }
      return null;
    };
    return visit(this.body);
  }
}

function createKeyboardEvent(
  target,
  { key = 'Enter', isComposing = false, repeat = false } = {},
) {
  return {
    type: 'keydown',
    target,
    key,
    isComposing,
    repeat,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    stopImmediatePropagation() {
      this.immediatePropagationStopped = true;
      this.propagationStopped = true;
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function loadMemoModule() {
  moduleSequence += 1;
  return import(new URL(`../../src/content/memoSidebar.js?case=${moduleSequence}`, import.meta.url));
}

function installDom() {
  const document = new FakeDocument();
  const window = new FakeEventTarget();
  window.location = { hostname: 'www.netflix.com' };
  globalThis.document = document;
  globalThis.window = window;
  globalThis.location = { href: 'https://www.netflix.com/watch/1' };
  FakeMutationObserver.instances = [];
  globalThis.MutationObserver = FakeMutationObserver;
  return { document, window };
}

function sidebarControls(sidebar) {
  const header = sidebar.children[0];
  const nameLabel = sidebar.children[2];
  return {
    closeButton: header.children[1],
    nameInput: nameLabel.children[0],
    saveButton: sidebar.children[3],
  };
}

test('a stale save completion does not alter a reopened sidebar', async () => {
  const { document } = installDom();
  const { MEMO_SIDEBAR_ID, openMemoSidebar } = await loadMemoModule();
  const save = createDeferred();
  const player = document.createElement('video');
  player.style.width = '75%';
  let playCount = 0;
  player.play = () => {
    playCount += 1;
  };

  const firstSidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => save.promise,
  });
  sidebarControls(firstSidebar).saveButton.onclick();

  const secondSidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => Promise.resolve(),
  });
  assert.equal(player.style.width, 'calc(100% - 20%)');

  save.resolve();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(document.getElementById(MEMO_SIDEBAR_ID), secondSidebar);
  assert.equal(player.style.width, 'calc(100% - 20%)');
  assert.equal(playCount, 0);

  sidebarControls(secondSidebar).closeButton.onclick();
  assert.equal(player.style.width, '75%');
});

test('reopening on another player restores both original widths', async () => {
  const { document } = installDom();
  const { openMemoSidebar } = await loadMemoModule();
  const firstPlayer = document.createElement('video');
  const secondPlayer = document.createElement('video');
  firstPlayer.style.width = '60%';
  secondPlayer.style.width = '85%';

  openMemoSidebar({ videoPlayer: firstPlayer });
  const secondSidebar = openMemoSidebar({ videoPlayer: secondPlayer });

  assert.equal(firstPlayer.style.width, '60%');
  assert.equal(secondPlayer.style.width, 'calc(100% - 20%)');

  sidebarControls(secondSidebar).closeButton.onclick();
  assert.equal(secondPlayer.style.width, '85%');
});

test('failed saves retain the draft and allow retry, including synchronous throws', async () => {
  for (const fail of [
    () => { throw new Error('storage unavailable'); },
    () => Promise.reject(new Error('storage unavailable')),
    () => ({ ok: false }),
  ]) {
    const { document } = installDom();
    const { MEMO_SIDEBAR_ID, openMemoSidebar } = await loadMemoModule();
    const player = document.createElement('video');
    player.style.width = '80%';
    let playCount = 0;
    player.play = () => { playCount += 1; };
    let saveCount = 0;
    const sidebar = openMemoSidebar({
      videoPlayer: player,
      onSave: (data) => {
        assert.equal(data.clipName, '入力したメモ');
        saveCount += 1;
        return saveCount === 1 ? fail() : { ok: true };
      },
    });
    const controls = sidebarControls(sidebar);
    controls.nameInput.value = '入力したメモ';
    controls.saveButton.onclick();
    controls.saveButton.onclick();
    assert.equal(controls.saveButton.disabled, true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(saveCount, 1);
    assert.equal(document.getElementById(MEMO_SIDEBAR_ID), sidebar);
    assert.equal(controls.nameInput.value, '入力したメモ');
    assert.equal(controls.nameInput.disabled, false);
    assert.equal(controls.saveButton.disabled, false);
    assert.match(sidebar.children[4].textContent, /保存できませんでした/);
    assert.equal(playCount, 0);

    controls.saveButton.onclick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(saveCount, 2);
    assert.equal(document.getElementById(MEMO_SIDEBAR_ID), null);
    assert.equal(player.style.width, '80%');
    assert.equal(playCount, 1);
  }
});

test('a queued save closes once even when sync and playback fail', async () => {
  const { document } = installDom();
  const { MEMO_SIDEBAR_ID, openMemoSidebar } = await loadMemoModule();
  const player = document.createElement('video');
  player.play = () => Promise.reject(new Error('play blocked'));
  let saveCount = 0;
  const sidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => {
      saveCount += 1;
      return { ok: false, queued: true };
    },
  });
  const controls = sidebarControls(sidebar);
  controls.saveButton.onclick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.getElementById(MEMO_SIDEBAR_ID), null);
  controls.saveButton.onclick();
  assert.equal(saveCount, 1);
});

test('Enter submits only from the name input', async () => {
  const { document, window } = installDom();
  const { openMemoSidebar } = await loadMemoModule();
  const player = document.createElement('video');
  player.play = () => {};
  let saveCount = 0;

  const firstSidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => {
      saveCount += 1;
    },
  });
  const firstControls = sidebarControls(firstSidebar);
  const closeEnter = createKeyboardEvent(firstControls.closeButton);
  window.dispatch(closeEnter);

  assert.equal(saveCount, 0);
  assert.equal(closeEnter.defaultPrevented, false);
  firstControls.closeButton.onclick();

  const secondSidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => {
      saveCount += 1;
    },
  });
  const inputEnter = createKeyboardEvent(sidebarControls(secondSidebar).nameInput);
  window.dispatch(inputEnter);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(saveCount, 1);
  assert.equal(inputEnter.defaultPrevented, true);
  assert.equal(inputEnter.immediatePropagationStopped, true);
});

test('closeMemoSidebar fully tears down the active session', async () => {
  const { document, window } = installDom();
  const { closeMemoSidebar, MEMO_SIDEBAR_ID, openMemoSidebar } =
    await loadMemoModule();
  const player = document.createElement('video');
  player.style.width = '70%';
  let closeCount = 0;

  openMemoSidebar({
    videoPlayer: player,
    onClose: () => {
      closeCount += 1;
    },
  });

  assert.equal(player.style.width, 'calc(100% - 20%)');
  assert.equal(window.listeners.get('keydown')?.size, 1);
  assert.equal(document.listeners.get('focusin')?.size, 1);

  assert.equal(closeMemoSidebar(), true);
  assert.equal(document.getElementById(MEMO_SIDEBAR_ID), null);
  assert.equal(player.style.width, '70%');
  assert.equal(window.listeners.get('keydown')?.size, 0);
  assert.equal(document.listeners.get('focusin')?.size, 0);
  assert.equal(closeCount, 1);
  assert.equal(closeMemoSidebar(), false);
});

test('superseding a memo session does not call its close callback', async () => {
  const { document } = installDom();
  const { closeMemoSidebar, openMemoSidebar } = await loadMemoModule();
  const player = document.createElement('video');
  let firstCloseCount = 0;

  openMemoSidebar({
    videoPlayer: player,
    onClose: () => {
      firstCloseCount += 1;
    },
  });
  openMemoSidebar({ videoPlayer: player });

  assert.equal(firstCloseCount, 0);
  closeMemoSidebar();
});

test('opening a memo requests that the comment panel close', async () => {
  const { document, window } = installDom();
  const {
    CLOSE_COMMENT_PANEL_EVENT,
    closeMemoSidebar,
    openMemoSidebar,
  } = await loadMemoModule();
  const player = document.createElement('video');
  let closeRequestCount = 0;
  window.addEventListener(CLOSE_COMMENT_PANEL_EVENT, () => {
    closeRequestCount += 1;
  });

  openMemoSidebar({ videoPlayer: player });

  assert.equal(closeRequestCount, 1);
  closeMemoSidebar();
});

test('opening a memo after the Netflix clip list preserves the true player width', async () => {
  const { document } = installDom();
  const { closeMemoSidebar, MEMO_SIDEBAR_ID, openMemoSidebar } =
    await loadMemoModule();
  const player = document.createElement('div');
  player.className = 'watch-video--player-view';
  player.style.width = '65%';
  document.body.appendChild(player);

  const clipList = document.createElement('div');
  clipList.id = MEMO_SIDEBAR_ID;
  clipList.dataset.sidebarType = 'clip-list';
  clipList.dataset.originalPlayerWidth = player.style.width;
  document.body.appendChild(clipList);
  player.style.width = 'calc(100% - 30%)';

  const memo = openMemoSidebar({ videoPlayer: player });

  assert.notEqual(memo, null);
  assert.equal(clipList.parentElement, null);
  assert.equal(player.style.width, 'calc(100% - 20%)');

  closeMemoSidebar();
  assert.equal(player.style.width, '65%');
});

test('site-side removal tears down memo listeners and restores the exact width', async () => {
  const { document, window } = installDom();
  const { closeMemoSidebar, openMemoSidebar } = await loadMemoModule();
  const player = document.createElement('video');
  player.style.width = '';
  const save = createDeferred();
  let playCount = 0;
  player.play = () => {
    playCount += 1;
  };
  let closeCount = 0;

  const sidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => save.promise,
    onClose: () => {
      closeCount += 1;
    },
  });
  const mountObserver = FakeMutationObserver.instances.at(-1);

  assert.equal(mountObserver?.connected, true);
  sidebarControls(sidebar).saveButton.onclick();
  sidebar.remove();
  mountObserver.trigger();

  assert.equal(player.style.width, '');
  assert.equal(window.listeners.get('keydown')?.size, 0);
  assert.equal(document.listeners.get('focusin')?.size, 0);
  assert.equal(mountObserver.connected, false);
  assert.equal(closeCount, 1);
  assert.equal(closeMemoSidebar(), false);

  save.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(playCount, 0);
});

test('memo Escape respects IME composition and restores focus on close', async () => {
  const { document, window } = installDom();
  const { MEMO_SIDEBAR_ID, openMemoSidebar } = await loadMemoModule();
  const player = document.createElement('video');
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();

  const sidebar = openMemoSidebar({ videoPlayer: player });
  const controls = sidebarControls(sidebar);

  assert.equal(sidebar.getAttribute('role'), 'dialog');
  assert.equal(
    sidebar.getAttribute('aria-labelledby'),
    `${MEMO_SIDEBAR_ID}-title`,
  );
  assert.equal(controls.closeButton.getAttribute('aria-label'), '録画メモを閉じる');

  const composingEscape = createKeyboardEvent(controls.nameInput, {
    key: 'Escape',
    isComposing: true,
  });
  window.dispatch(composingEscape);
  assert.equal(document.getElementById(MEMO_SIDEBAR_ID), sidebar);
  assert.equal(composingEscape.defaultPrevented, false);
  assert.equal(composingEscape.immediatePropagationStopped, true);

  const escape = createKeyboardEvent(controls.nameInput, { key: 'Escape' });
  window.dispatch(escape);
  assert.equal(document.getElementById(MEMO_SIDEBAR_ID), null);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(document.activeElement, trigger);
});

test('formatSeconds renders m:ss under an hour and h:mm:ss at or above one hour', async () => {
  installDom();
  const { formatSeconds } = await import('../../src/content/common.js');

  assert.equal(formatSeconds(0), '0:00');
  assert.equal(formatSeconds(9), '0:09');
  assert.equal(formatSeconds(65), '1:05');
  assert.equal(formatSeconds(599), '9:59');
  assert.equal(formatSeconds(3599), '59:59');
  assert.equal(formatSeconds(3600), '1:00:00');
  assert.equal(formatSeconds(3661), '1:01:01');
  assert.equal(formatSeconds(7325), '2:02:05');
});

test('formatSeconds floors fractions and clamps invalid input to zero', async () => {
  installDom();
  const { formatSeconds } = await import('../../src/content/common.js');

  assert.equal(formatSeconds(65.9), '1:05');
  assert.equal(formatSeconds(-30), '0:00');
  assert.equal(formatSeconds(Number.NaN), '0:00');
  assert.equal(formatSeconds(Number.POSITIVE_INFINITY), '0:00');
  assert.equal(formatSeconds(), '0:00');
});

test('cleanTitleText strips zero-width characters and trims', async () => {
  installDom();
  const { cleanTitleText } = await import('../../src/content/common.js');

  // Netflix の話数 span は文字間に U+FEFF が挿入される
  assert.equal(cleanTitleText('\uFEFFエ\uFEFFピ\uFEFFソ\uFEFFー\uFEFFド16: '), 'エピソード16:');
  assert.equal(cleanTitleText('物怪\u200Bと武士'), '物怪と武士');
  assert.equal(cleanTitleText('  刃牙道  '), '刃牙道');
  assert.equal(cleanTitleText('\uFEFF\u200B'), '');
  assert.equal(cleanTitleText(undefined), '');
  assert.equal(cleanTitleText(null), '');
  assert.equal(cleanTitleText(42), '');
});

test('buildClipName joins the series and episode titles', async () => {
  installDom();
  const { buildClipName } = await import('../../src/content/common.js');

  assert.equal(buildClipName('刃牙道', '物怪と武士'), '刃牙道｜物怪と武士');
  assert.equal(buildClipName('\uFEFF刃牙道', ' 物怪と武士 '), '刃牙道｜物怪と武士');
  // span が 1 つしか無い動画では作品名だけを返す
  assert.equal(buildClipName('刃牙道', ''), '刃牙道');
  assert.equal(buildClipName('刃牙道', undefined), '刃牙道');
  assert.equal(buildClipName('', '物怪と武士'), '物怪と武士');
  assert.equal(buildClipName(undefined, undefined), '');
});

for (const synchronous of [false, true]) {
  test(`a ${synchronous ? 'synchronous' : 'rejected'} save failure preserves the draft and allows retry`, async (t) => {
    t.mock.method(console, 'error', () => {});
    const { document } = installDom();
    const { MEMO_SIDEBAR_ID, openMemoSidebar } = await loadMemoModule();
    const player = document.createElement('video');
    player.style.width = '75%';
    let playCount = 0;
    player.play = () => { playCount += 1; };
    const attempts = [];
    const sidebar = openMemoSidebar({
      videoPlayer: player,
      data: { StartTime: 10, EndTime: 20 },
      onSave: (data) => {
        attempts.push(data);
        if (attempts.length > 1) return { queued: true };
        if (synchronous) throw new Error('storage unavailable');
        return Promise.reject(new Error('storage unavailable'));
      },
    });
    const { nameInput, saveButton } = sidebarControls(sidebar);
    nameInput.value = '  再試行する名前  ';
    assert.doesNotThrow(() => saveButton.onclick());
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(document.getElementById(MEMO_SIDEBAR_ID), sidebar);
    assert.equal(nameInput.value, '  再試行する名前  ');
    assert.equal(player.style.width, 'calc(100% - 20%)');
    assert.equal(playCount, 0);
    assert.equal(saveButton.disabled, false);
    const error = sidebar.children.find((child) => child.getAttribute('role') === 'alert');
    assert.equal(error.hidden, false);
    assert.match(error.textContent, /保存できませんでした/);

    saveButton.onclick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    assert.equal(attempts[1].clipName, '再試行する名前');
    assert.equal(document.getElementById(MEMO_SIDEBAR_ID), null);
    assert.equal(player.style.width, '75%');
    assert.equal(playCount, 1);
  });
}

test('repeated clicks and Enter submit once while saving', async () => {
  const { document, window } = installDom();
  const { openMemoSidebar } = await loadMemoModule();
  const pending = createDeferred();
  const player = document.createElement('video');
  let saveCount = 0;
  const sidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => { saveCount += 1; return pending.promise; },
  });
  const { nameInput, saveButton } = sidebarControls(sidebar);
  saveButton.onclick();
  saveButton.onclick();
  window.dispatch(createKeyboardEvent(nameInput));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(saveCount, 1);
  assert.equal(saveButton.disabled, true);
  pending.resolve({ ok: false, queued: true, syncResult: { reason: 'missing_token' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sidebar.parentElement, null, 'a queued clip is saved even if remote sync is pending');
});

test('a late save failure does not alter a reopened sidebar', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { document } = installDom();
  const { MEMO_SIDEBAR_ID, openMemoSidebar } = await loadMemoModule();
  const pending = createDeferred();
  const player = document.createElement('video');
  const oldSidebar = openMemoSidebar({ videoPlayer: player, onSave: () => pending.promise });
  sidebarControls(oldSidebar).saveButton.onclick();
  const sidebar = openMemoSidebar({ videoPlayer: player });
  sidebarControls(sidebar).nameInput.value = '新しい入力';
  pending.reject(new Error('late storage failure'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(document.getElementById(MEMO_SIDEBAR_ID), sidebar);
  assert.equal(sidebarControls(sidebar).nameInput.value, '新しい入力');
  assert.equal(player.style.width, 'calc(100% - 20%)');
  assert.equal(document.activeElement, sidebarControls(sidebar).nameInput);
  sidebarControls(sidebar).closeButton.onclick();
});

test('closing during a save prevents a late completion from resuming playback', async () => {
  const { document } = installDom();
  const { openMemoSidebar } = await loadMemoModule();
  const pending = createDeferred();
  const player = document.createElement('video');
  let playCount = 0;
  let closeCount = 0;
  player.play = () => { playCount += 1; };
  const sidebar = openMemoSidebar({
    videoPlayer: player,
    onSave: () => pending.promise,
    onClose: () => { closeCount += 1; },
  });
  const controls = sidebarControls(sidebar);
  controls.saveButton.onclick();
  controls.closeButton.onclick();
  pending.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(playCount, 0);
  assert.equal(closeCount, 1);
});

test('the public facade keeps one client ID and creation time across save retries', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { document } = installDom();
  const { openMemoSidebar } = await import('../../src/content/common.js');
  const attempts = [];
  const sidebar = openMemoSidebar({
    videoPlayer: document.createElement('video'),
    data: { StartTime: 10, EndTime: 20 },
    onSave: (data) => {
      attempts.push(data);
      if (attempts.length === 1) throw new Error('try again');
    },
  });
  const controls = sidebarControls(sidebar);
  await controls.saveButton.onclick();
  await controls.saveButton.onclick();
  assert.ok(attempts[0].clientItemId);
  assert.equal(attempts[0].clientItemId, attempts[1].clientItemId);
  assert.equal(attempts[0].createdAt, attempts[1].createdAt);
});
