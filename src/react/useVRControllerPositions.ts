import { useXRInputSourceState } from '@react-three/xr'
import { type RefObject, useRef, useState } from 'react'
import type { VRTransforms } from '../core/types.js'
import { createVRTransformsUpdater } from '../core/vrTransforms.js'
import { resolveXRManager, useInputFrame } from './r3fAdapter.js'

/**
 * VR コントローラーと HMD の位置・回転を取得するフック。
 *
 * @returns 左右のコントローラーと HMD の位置・回転（XROrigin ローカル座標）を保持する ref
 */
export function useVRControllerPositions(): RefObject<VRTransforms> {
  // コントローラー入力
  const leftController = useXRInputSourceState('controller', 'left')
  const rightController = useXRInputSourceState('controller', 'right')
  // ハンドトラッキング入力（Vision Pro 等）
  const leftHand = useXRInputSourceState('hand', 'left')
  const rightHand = useXRInputSourceState('hand', 'right')

  const [updater] = useState(createVRTransformsUpdater)
  // 返り値をフックインスタンス固有の固定オブジェクトとして管理する（毎フレーム新しいオブジェクトを作らない）
  const transformsRef = useRef<VRTransforms>(updater.transforms)

  useInputFrame((state) => {
    // 左右の入力ソースを取得（ハンドトラッキング優先、コントローラーフォールバック）
    const leftInputSource = leftHand?.inputSource ?? leftController?.inputSource
    const rightInputSource = rightHand?.inputSource ?? rightController?.inputSource

    updater.update(resolveXRManager(state), state.camera, leftInputSource, rightInputSource)
  })

  return transformsRef
}
