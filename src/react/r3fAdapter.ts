// ADR: 公開パッケージ内の @react-three/fiber 依存（import パス・v9 の state.gl と
// v10 の state.renderer の差異・フレーム実行順指定）はこのアダプタ 1 ファイルに隔離する。
import { useFrame } from '@react-three/fiber'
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
 * 入力更新コールバックを R3F のフレームループへ登録する。
 *
 * @remarks
 * v9 では既定の優先度で `useFrame` を登録する。v10 への移行時はこの関数内のみを
 * `phase: 'input'` 指定へ差し替えられるように境界を設けている。
 */
export function useInputFrame(callback: (state: R3FFrameStateLike, delta: number) => void): void {
  useFrame(callback)
}
