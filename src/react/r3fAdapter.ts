// ADR: 公開パッケージ内の @react-three/fiber 依存（import パス・v9 の state.gl と
// v10 の state.renderer の差異・フレーム実行順指定）はこのアダプタ 1 ファイルに隔離する。
// ライブラリ利用側の JSX 型汚染と WebGPU/Legacy エントリー依存を避けるため /extension を参照する。
import { useFrame } from '@react-three/fiber/extension'
import type { CameraPoseLike, XRManagerLike } from '../core/vrTransforms.js'

/** R3F v9（`gl`）と v10（`renderer`）のフレーム状態に共通する最小構造 */
export interface R3FFrameStateLike {
  readonly renderer?: { readonly xr?: XRManagerLike | null } | null
  readonly gl?: { readonly xr?: XRManagerLike | null } | null
  readonly camera: CameraPoseLike
}

/**
 * R3F のフレーム状態から XR マネージャーを取得する。
 *
 * @remarks
 * v10 WebGPU では `state.gl` が `null` で `state.renderer` に存在し、
 * v9 では `state.gl` に存在するため、`renderer` 優先でフォールバックする。
 */
export function resolveXRManager(state: R3FFrameStateLike): XRManagerLike | undefined {
  return (state.renderer ?? state.gl)?.xr ?? undefined
}

/**
 * 後続の `update` フェーズの IK 計算が同フレームの最新値を読めるよう、入力フェーズで毎フレーム実行する。
 */
export function useInputFrame(callback: (state: R3FFrameStateLike, delta: number) => void): void {
  useFrame(callback, { phase: 'input' })
}
