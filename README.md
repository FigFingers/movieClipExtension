# Netflix Movie Clipper

A Chrome extension for recording clips on Netflix and Disney+, replaying clips and
playlists from the companion site, syncing clip metadata, and reading or posting clip comments.

コーディングエージェント向けの開発・検証・PR 作成手順は [AGENTS.md](AGENTS.md) を参照してください。

## 🚀 Setup Instructions

### 1. Install dependencies

CI と同じ Node.js 24 を使用してください。

```bash
npm ci
```

### 2. Build the project

```bash
npm run build   # 一回ビルド
npm run watch   # webpack --watch（普段の Chrome で開発するとき）
npm run dev     # webpack の watch とモック・専用 Chromium を起動（「E2E テスト」の節を参照）
```

`manifest.json` が参照する5つの webpack bundle（`background.js` / `content.js` /
`content_disney.js` / `extension_link.js` / `getClipData.js`）は `dist/` に生成されます。
`dist/` は Git 管理外なので、clean clone を初めて読み込む前と、これらの entry または
依存ソースを変更した後は build が必要です。

一方、`src/inject/inject_script.js`、`src/util/history_change.js`、
`src/content/extension_present.js` は manifest から直接読み込まれるため webpack の対象外です。
いずれの変更後も `chrome://extensions/` で拡張を再読み込みし、対象ページも再読み込みしてください。

変更後の検証:

```bash
npm run lint
npm test
npm run build   # clean clone、または webpack entry / import 先 / config の変更時
```

### 3. Load as a Chrome Extension

1. Open `chrome://extensions/`
2. Enable "Developer Mode"
3. Click "Load unpacked" and select the repository root

### 4. サイト側にこの拡張の ID を登録する

クリップ同期とトークン自動更新は background service worker から `Origin: chrome-extension://<ID>` で
サイト API に届きます。サイト側でもこの origin を許可してください。react--site の現在想定する
local development 設定例は次のとおりです（実際の変数名は対象 commit / branch でも確認してください）:

1. `chrome://extensions/` で読み込んだ拡張の ID をコピー
2. react--site の `.env.local` に設定して dev サーバを再起動

```
CLIP_API_ALLOWED_ORIGINS=http://localhost:3000,chrome-extension://<拡張ID>
```

## 🌐 API Configuration

API endpoint の基点は `src/api.js` で定義されています:

```js
export const API_URL = 'http://localhost:3000/api/';
```

接続先は単一設定ではありません。origin または port を変更するときは、次も同時に確認してください:

- `manifest.json` の `host_permissions` と localhost 用 `content_scripts.matches`
- `src/background/background.js` の `DEMO_BASE_URL`
- サイト側の許可 origin と拡張 ID の設定

## 🔗 サイト連携の仕組み（概要）

- 連携: サイトから受け取った `EXT_LINK_WITH_LINK_TOKEN` の短期トークンを background が `POST /api/extension/link` で交換する。旧サイト向けに `EXT_LINK_WITH_AUTH_TOKEN` も受け付ける。
- 同期: 保存ボタン → background が `pendingClips`（chrome.storage.local）に保存 → パネルを閉じ、別途 `POST /api/extension/sync`（Bearer）。失敗時は 15 分毎の alarm と SW 起動時に再送
- トークン更新: background が 6 時間毎+SW 起動時に期限を確認し、有効期限が未設定または残り 15 日以下で `POST /api/extension/token/refresh`（ローテーション）
- 連携解除: サイト `/account` の「連携を解除」→ `POST /api/extension/unlink` → `EXTENSION_UNLINKED` postMessage で拡張がトークン破棄（取り逃しても次回同期の 401 で自己修復）

サイト側の契約は react--site の対象コミットと照合してください。同期成功時は `ok: true` と送信対象の `acceptedItemIds` を確認し、受理された項目だけを除去します。
保存できなかった場合は、パネル内にエラーを表示して名前と録画区間を保持します。同じ保存ボタンで再試行できます。
同期の応答が不正な場合や、400 の応答で不正項目を特定できない場合も、未送信クリップを保持します。

## E2E テスト（配信サービス・サイトのモック）

Node.js 24 を使用します。モックのソースは `e2e/mock/` に同梱しているため、このリポジトリだけで実行できます。

開発時は `npm run dev` を実行すると、モックサーバーと拡張を読み込んだ専用 Chromium が起動し、Netflix、Disney+、モック管理画面を開きます。拡張のソース変更時は再ビルド後に拡張とモックのタブを再読み込みします。再読み込みによりページの再生位置や入力中の内容は失われます。初回は `npm run test:e2e:install` で Chromium のインストールが必要です。終了はブラウザーを閉じるか Ctrl+C を押します。

`npm run dev` のモックは別の空きポートで起動し、管理画面の URL をターミナルに表示します。`localhost:3000` は起動中の配布元サイトにそのまま接続するため、連携・同期 API もそのサイトへ送信されます。E2E テストでは引き続きサイト API もモックへ振り分けます。
初回はルートで依存パッケージと Playwright の Chromium を準備してください。

```powershell
npm.cmd ci
npm.cmd run test:e2e:install
npm.cmd run test:e2e
```

`test:e2e` は現在のソースをビルドしてから、拡張を読み込んだ Chromium を画面なしで起動します。
モックは空きポートで起動し、配信サービスへのアクセスと `localhost:3000` の API をモックに振り分けます。
本物の配信サービスへのログインや、サイトの開発サーバーの起動は不要です。

ブラウザーを表示したい場合:

```powershell
$env:E2E_HEADED = '1'
npm.cmd run test:e2e
```

検証するのは Netflix のシリーズ・映画の保存、保存のキャンセル、短すぎる区間の拒否と再録画、
Disney+ の作品時刻による保存、未連携のキューから連携後の同期、500 後の alarm 再送、401 後の認証解除とキュー保持です。
両サービスのローカル保存失敗からの再試行と、不正JSONの200・項目不明の400後の再送も検証します。
配信サービスをまたぐ同時保存と、同期が応答しない場合の通信期限・再送も対象です。
各テストでブラウザープロファイルとサーバーを作り直すため、普段使う拡張の保存データには触れません。

失敗時には `out/e2e/run-*/<ケース名>/` にスクリーンショット、`trace.zip`、`diagnostics.json` を残します（全テストが通った実行のフォルダーは消します）。
トレースはルートで `npx playwright show-trace <trace.zip のパス>` を実行して確認できます。
生成する 60 秒の WebM は `out/e2e/media/` にキャッシュします（`MOVIE_CLIPPER_MOCK_CACHE` が設定済みならその場所）。

通常の `npm test` は単体テストのみを実行し、Chromium のインストールは不要です。
CI では単体テストと E2E の両方を実行し、E2E 失敗時の診断ファイルを artifact に保存します。

## 使用画面の画像を自動生成する

E2E と同じ準備をしたあと、次のコマンドで拡張を実際に操作してスクリーンショットを生成できます。

```powershell
npm.cmd run screenshots
```

`out/screenshots/` に Netflix の視聴・録画中・保存パネル、Disney+ の保存パネル、
サイトの連携後・同期済みクリップ一覧の PNG を出力します。`index.html` で画像を閲覧でき、
`overview.png` は 6 画面をまとめた一覧画像です。各画面は 1440 × 900 px で撮影します。
動画・配信サービス・サイトにはテスト用モックを使います。
