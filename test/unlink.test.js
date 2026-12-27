import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';

const INSTANCE_ID = '0b0c3c9e-5d1f-4c2a-9a33-6f1f2d6b8e10';
const OTHER_INSTANCE_ID = 'f1e2d3c4-b5a6-4789-8abc-def012345678';
const SITE_SENDER = { origin: 'http://localhost:3000', url: 'http://localhost:3000/account' };
const EXPIRES_SOON = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
const EXPIRES_LATER = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();

const messageListeners = [];
const originalConsole = { log: console.log, warn: console.warn };
const originalFetch = globalThis.fetch;
let store = { extensionInstanceId: INSTANCE_ID };
let finishStartupSync;
const startupSync = new Promise((resolve) => {
  finishStartupSync = resolve;
});
let requests = [];

const tick = () => new Promise((resolve) => setImmediate(resolve));
const ignoreListener = { addListener: () => {} };

// storage の応答も別タスクで返し、解除が割り込める実際の順序に近づける。
globalThis.chrome = {
  runtime: {
    lastError: undefined,
    onMessage: { addListener: (listener) => messageListeners.push(listener) },
    onStartup: ignoreListener,
    onInstalled: ignoreListener,
    onConnect: ignoreListener,
    sendMessage: (message, callback) => dispatch(message).then(callback),
  },
  tabs: { onRemoved: ignoreListener, onCreated: ignoreListener, onUpdated: ignoreListener },
  alarms: { create: () => {}, onAlarm: ignoreListener },
  storage: {
    local: {
      get(keys, callback) {
        const result = {};
        for (const key of [].concat(keys)) {
          if (key in store) result[key] = store[key];
        }
        setImmediate(() => {
          callback(result);
          if (keys.includes('pendingClips')) finishStartupSync();
        });
      },
      set(items, callback) {
        Object.assign(store, items);
        setImmediate(() => callback?.());
      },
      remove(keys, callback) {
        for (const key of [].concat(keys)) delete store[key];
        setImmediate(() => callback?.());
      },
    },
  },
};

function dispatch(message, sender = SITE_SENDER) {
  return new Promise((resolve) => {
    const pending = messageListeners.filter((listener) => listener(message, sender, resolve) === true);
    assert.ok(pending.length <= 1, message.type);
    if (pending.length === 0) resolve(undefined);
  });
}

async function waitForRequest(count = 1) {
  for (let i = 0; i < 100 && requests.length < count; i += 1) await tick();
  assert.equal(requests.length, count);
  return requests[count - 1];
}

function isLinked() {
  return Boolean(store.extensionAuthToken) || store.extensionLinked === true;
}

const link = (linkToken) => dispatch({
  type: 'LINK_WITH_LINK_TOKEN',
  extensionInstanceId: INSTANCE_ID,
  linkToken,
});
const unlink = (extensionInstanceId = INSTANCE_ID) => handleExtensionUnlinked({
  type: 'EXTENSION_UNLINKED',
  extensionInstanceId,
});

console.log = () => {};
await import('../src/background/background.js');
const { checkAndRefreshToken } = await import('../src/background/tokenRefresh.js');
const { handleExtensionUnlinked } = await import('../src/content/extensionSync.js');
await startupSync;

beforeEach(() => {
  console.log = () => {};
  console.warn = () => {};
  store = { extensionInstanceId: INSTANCE_ID };
  requests = [];
  globalThis.fetch = (url, init) => new Promise((resolve) => {
    requests.push({
      url,
      init,
      respond: (status, body) => resolve({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }),
    });
  });
});

afterEach(() => {
  Object.assign(console, originalConsole);
  globalThis.fetch = originalFetch;
});

test('解除すると認証情報を消し、instanceId と未送信クリップは残す', async () => {
  const pendingClips = [{ clientItemId: 'clip-1', url: 'https://www.netflix.com/watch/1' }];
  Object.assign(store, {
    extensionAuthToken: 'current',
    extensionTokenExpiresAt: EXPIRES_LATER,
    extensionLinked: true,
    pendingClips,
  });

  assert.deepEqual(await unlink(), { ok: true });
  assert.deepEqual(store, {
    extensionInstanceId: INSTANCE_ID,
    extensionLinked: false,
    extensionAuthToken: null,
    extensionTokenExpiresAt: null,
    extensionTokenRefreshBackoff: null,
    pendingClips,
  });
});

test('交換の応答待ち中に解除されたら、届いたトークンを保存しない', async () => {
  const linking = link('before-unlink');
  const request = await waitForRequest();

  await unlink();
  request.respond(200, { ok: true, extensionAuthToken: 'stale', expiresAt: EXPIRES_LATER });

  assert.deepEqual(await linking, { ok: false, reason: 'unlinked_during_exchange' });
  assert.equal(isLinked(), false);
});

test('応答と解除がどの順で重なっても、解除後に連携状態へ戻らない', async () => {
  for (let delay = 0; delay < 8; delay += 1) {
    store = { extensionInstanceId: INSTANCE_ID };
    requests = [];
    const linking = link('racing');
    const request = await waitForRequest();

    request.respond(200, { ok: true, extensionAuthToken: 'racing', expiresAt: EXPIRES_LATER });
    for (let i = 0; i < delay; i += 1) await tick();
    await Promise.all([unlink(), linking]);

    assert.equal(isLinked(), false, `delay=${delay}`);
  }
});

test('順番待ちの交換は、解除されたら linkToken を送らない', async () => {
  const first = link('first');
  const second = link('second');
  const request = await waitForRequest();

  await unlink();
  request.respond(200, { ok: true, extensionAuthToken: 'stale', expiresAt: EXPIRES_LATER });

  assert.equal((await first).reason, 'unlinked_during_exchange');
  assert.equal((await second).reason, 'unlinked_during_exchange');
  assert.equal(requests.length, 1);
  assert.equal(isLinked(), false);
});

test('解除した後の再連携は保存する', async () => {
  await unlink();
  const linking = link('after-unlink');
  (await waitForRequest()).respond(200, {
    ok: true,
    extensionAuthToken: 'relinked',
    expiresAt: EXPIRES_LATER,
  });

  assert.deepEqual(await linking, { ok: true, linked: true });
  assert.equal(store.extensionAuthToken, 'relinked');
  assert.equal(store.extensionLinked, true);
});

test('別のブラウザーの解除では、交換中の連携も保存済みのトークンも取り消さない', async () => {
  store.extensionAuthToken = 'current';
  const linking = link('mine');
  const request = await waitForRequest();

  assert.deepEqual(await unlink(OTHER_INSTANCE_ID), { ok: false, reason: 'instance_mismatch' });
  assert.equal(store.extensionAuthToken, 'current');
  request.respond(200, { ok: true, extensionAuthToken: 'linked', expiresAt: EXPIRES_LATER });

  assert.deepEqual(await linking, { ok: true, linked: true });
  assert.equal(store.extensionAuthToken, 'linked');
});

test('サイトのページ以外からの解除を受け付けない', async () => {
  store.extensionAuthToken = 'current';
  const result = await dispatch(
    { type: 'UNLINK_EXTENSION', extensionInstanceId: INSTANCE_ID },
    { origin: 'https://www.netflix.com' },
  );

  assert.deepEqual(result, { ok: false, reason: 'forbidden' });
  assert.equal(store.extensionAuthToken, 'current');
});

test('旧方式のトークン保存もサイトのページ以外から受け付けない', async () => {
  const result = await dispatch({
    type: 'SAVE_EXTENSION_AUTH_TOKEN',
    extensionInstanceId: INSTANCE_ID,
    extensionAuthToken: 'unexpected',
  }, { origin: 'https://www.netflix.com' });
  assert.deepEqual(result, { ok: false, reason: 'forbidden' });
  assert.equal(isLinked(), false);
});

test('トークン更新中に解除されたら旧方式の保存待ちと更新失敗のバックオフを破棄する', async () => {
  Object.assign(store, { extensionAuthToken: 'current', extensionTokenExpiresAt: EXPIRES_SOON });
  const refreshing = checkAndRefreshToken();
  const request = await waitForRequest();
  const pendingSave = dispatch({
    type: 'SAVE_EXTENSION_AUTH_TOKEN',
    extensionInstanceId: INSTANCE_ID,
    extensionAuthToken: 'old',
  });
  await unlink();
  request.respond(500, {});
  assert.equal((await refreshing).reason, 'superseded');
  assert.equal((await pendingSave).reason, 'unlinked_during_exchange');
  assert.equal(isLinked(), false);
  assert.equal(store.extensionTokenRefreshBackoff, null);
});

test('トークン更新の応答待ち中に解除されたら、新しいトークンを保存しない', async () => {
  for (let delay = 0; delay < 8; delay += 1) {
    store = {
      extensionInstanceId: INSTANCE_ID,
      extensionAuthToken: 'current',
      extensionTokenExpiresAt: EXPIRES_SOON,
      extensionLinked: true,
    };
    requests = [];
    const refreshing = checkAndRefreshToken();
    const request = await waitForRequest();

    const unlinkFirst = delay === 0;
    if (unlinkFirst) await unlink();
    request.respond(200, { ok: true, extensionAuthToken: 'rotated', expiresAt: EXPIRES_LATER });
    for (let i = 0; i < delay; i += 1) await tick();
    const [result] = await Promise.all([refreshing, unlinkFirst ? null : unlink()]);

    if (unlinkFirst) assert.deepEqual(result, { ok: false, reason: 'superseded' });
    assert.equal(isLinked(), false, `delay=${delay}`);
  }
});

test('トークン更新中に再連携されたら、再連携のトークンを残す', async () => {
  Object.assign(store, { extensionAuthToken: 'current', extensionTokenExpiresAt: EXPIRES_SOON });
  const refreshing = checkAndRefreshToken();
  const request = await waitForRequest();

  store.extensionAuthToken = 'relinked';
  store.extensionTokenExpiresAt = EXPIRES_LATER;
  request.respond(200, { ok: true, extensionAuthToken: 'rotated', expiresAt: EXPIRES_LATER });

  assert.deepEqual(await refreshing, { ok: false, reason: 'superseded' });
  assert.equal(store.extensionAuthToken, 'relinked');
});

test('解除も再連携もなければ、更新したトークンを保存する', async () => {
  Object.assign(store, { extensionAuthToken: 'current', extensionTokenExpiresAt: EXPIRES_SOON });
  const refreshing = checkAndRefreshToken();
  (await waitForRequest()).respond(200, {
    ok: true,
    extensionAuthToken: 'rotated',
    expiresAt: EXPIRES_LATER,
  });

  assert.deepEqual(await refreshing, { ok: true, refreshed: true });
  assert.equal(store.extensionAuthToken, 'rotated');
  assert.equal(store.extensionTokenExpiresAt, EXPIRES_LATER);
});
