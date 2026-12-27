// 認証を読み書きする処理は、全て同じ実行列を共有する。
export { runAuthExclusive as runExclusive } from './exclusive.js';
