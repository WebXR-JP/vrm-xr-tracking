// ADR: 確認ページ内の @react-three/fiber・@react-three/drei 依存（import パスと
// state.gl / state.renderer の差異）をこの 1 ファイルに集約し、v9/v10 切替時の変更を局所化する
import type { XRManagerLike } from '../src/core/vrTransforms'

export { Line, OrbitControls } from '@react-three/drei'
export { Canvas, useFrame, useThree } from '@react-three/fiber'

/** R3F のフレーム状態から XR マネージャーを取得する（v9 の gl と v10 の renderer を吸収） */
export function getXRManager(state: {
  readonly renderer?: { readonly xr?: XRManagerLike | null } | null
  readonly gl?: { readonly xr?: XRManagerLike | null } | null
}): XRManagerLike | undefined {
  return (state.renderer ?? state.gl)?.xr ?? undefined
}
