// ADR: r3f10 専用の入力フェーズ登録だけをこのファイルに隔離する。
// R3F のバージョンで異なるのはフレームへの登録方法（v10 の `phase: 'input'` と
// v9 の負 priority）のみで、状態の読み方（`R3FFrameStateLike` / `resolveXRManager`）と
// フック本体は `./trackingHooks.js` で両入口共有する。
// ライブラリ利用側の JSX 型汚染と WebGPU/Legacy エントリー依存を避けるため /extension を参照する。
import { useFrame } from '@react-three/fiber/extension'
import type { R3FFrameStateLike } from './trackingHooks.js'

export type { R3FFrameStateLike } from './trackingHooks.js'
export { resolveXRManager } from './trackingHooks.js'

/**
 * 後続の `update` フェーズの IK 計算が同フレームの最新値を読めるよう、入力フェーズで毎フレーム実行する。
 */
export function useInputFrame(callback: (state: R3FFrameStateLike, delta: number) => void): void {
  useFrame(callback, { phase: 'input' })
}
