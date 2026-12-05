import { useFrame } from '@react-three/fiber/extension'
import { useXRInputSourceState } from '@react-three/xr'
import { type RefObject, useRef } from 'react'
import {
  createControllerTransform,
  getControllerSpace,
  updateTransformFromPose,
} from '../core/controllerPose.js'
import type { ControllerTransform, VRTransforms } from '../core/types.js'

/**
 * コントローラーまたはハンドの姿勢からトランスフォームを更新する。
 */
function updateController(
  inputSource: XRInputSource | undefined,
  frame: XRFrame,
  referenceSpace: XRReferenceSpace,
  transformRef: RefObject<ControllerTransform | null>,
): void {
  if (!inputSource) {
    transformRef.current = null
    return
  }

  const space = getControllerSpace(inputSource)
  if (!space) return

  let pose: XRPose | undefined
  try {
    pose = frame.getPose(space, referenceSpace)
  } catch {
    // セッション再入場直後、旧セッションの XRSpace が残っている間はスキップする
    return
  }
  if (!pose) return

  // ハンドトラッキングかどうかを判定（hand プロパティが存在すればハンドトラッキング）
  const isHandTracking = !!inputSource.hand

  if (!transformRef.current) {
    transformRef.current = createControllerTransform(isHandTracking)
  } else {
    // 既存の transform がある場合もフラグを更新する（切り替え対応）
    transformRef.current.isHandTracking = isHandTracking
  }

  updateTransformFromPose(transformRef.current, pose)
}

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
  const leftRef = useRef<ControllerTransform | null>(null)
  const rightRef = useRef<ControllerTransform | null>(null)
  const hmdRef = useRef<ControllerTransform | null>(null)

  // 返り値をフックインスタンス固有の固定オブジェクトとして管理する（毎フレーム新しいオブジェクトを作らない）
  const transformsRef = useRef<VRTransforms>({
    leftController: null,
    rightController: null,
    hmd: null,
  })

  // 後続の update フェーズで実行される IK 計算が同フレームの最新値を読めるよう input フェーズで更新する
  useFrame(
    (state) => {
      const { renderer, camera } = state
      const xr = renderer?.xr
      if (!xr) return

      const session = xr.getSession()
      if (!session) {
        leftRef.current = null
        rightRef.current = null
        hmdRef.current = null
        transformsRef.current.leftController = null
        transformsRef.current.rightController = null
        transformsRef.current.hmd = null
        return
      }

      const referenceSpace = xr.getReferenceSpace()
      if (!referenceSpace) return
      const frame = xr.getFrame()
      if (!frame) return

      // 左右の入力ソースを取得（ハンドトラッキング優先、コントローラーフォールバック）
      const leftInputSource = leftHand?.inputSource ?? leftController?.inputSource
      const rightInputSource = rightHand?.inputSource ?? rightController?.inputSource

      updateController(leftInputSource, frame, referenceSpace, leftRef)
      updateController(rightInputSource, frame, referenceSpace, rightRef)

      if (!hmdRef.current) {
        hmdRef.current = createControllerTransform(false)
      }
      // XR 提示中は XRManager が現フレームの XROrigin ローカル姿勢を反映済みの xr.getCamera() を参照する
      const xrCamera = xr.isPresenting ? xr.getCamera() : camera
      hmdRef.current.position.copy(xrCamera.position)
      hmdRef.current.rotation.copy(xrCamera.quaternion)

      // 固定オブジェクトの参照先を更新（毎フレーム新しいオブジェクトを作らない）
      transformsRef.current.leftController = leftRef.current
      transformsRef.current.rightController = rightRef.current
      transformsRef.current.hmd = hmdRef.current
    },
    { phase: 'input' },
  )

  return transformsRef
}
