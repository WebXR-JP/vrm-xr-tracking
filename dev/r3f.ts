// ADR: npm 版の @react-three/xr@^6.6.32 が内部で state.gl を参照し、dev/loadVRM.ts も
// GLSL ベースの既定 MToonMaterial を使うため、確認ページは /legacy エントリーを利用する
import type { XRManagerLike } from '../src/core/vrTransforms'

export { Line, OrbitControls } from '@react-three/drei/legacy'
export { Canvas, useFrame, useThree } from '@react-three/fiber/legacy'

/** R3F のフレーム状態から XR マネージャーを取得する（v9 の gl と v10 の renderer を吸収） */
export function getXRManager(state: {
  readonly renderer?: { readonly xr?: XRManagerLike | null } | null
  readonly gl?: { readonly xr?: XRManagerLike | null } | null
}): XRManagerLike | undefined {
  return (state.renderer ?? state.gl)?.xr ?? undefined
}
