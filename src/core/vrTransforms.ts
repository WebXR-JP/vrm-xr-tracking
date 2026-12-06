import type { Quaternion, Vector3 } from 'three'
import {
  createControllerTransform,
  getControllerSpace,
  updateTransformFromPose,
} from './controllerPose.js'
import type { ControllerTransform, VRTransforms } from './types.js'

/** カメラの位置・回転を表す最小構造 */
export interface CameraPoseLike {
  readonly position: Vector3
  readonly quaternion: Quaternion
}

/** Three.js の WebXRManager / WebGPU XRManager と構造的に互換な XR 管理インターフェース */
export interface XRManagerLike {
  readonly isPresenting: boolean
  getSession(): XRSession | null
  getReferenceSpace(): XRReferenceSpace | null
  getFrame(): XRFrame | null
  getCamera(): CameraPoseLike
}

/**
 * WebXR のコントローラー（またはハンド）と HMD の姿勢を毎フレーム更新するアップデータ。
 *
 * @remarks
 * {@link transforms} はインスタンス固有の固定オブジェクトをインプレースで書き換えるため、
 * 毎フレーム新しいオブジェクトを確保しない。
 */
export interface VRTransformsUpdater {
  /** 左右のコントローラーと HMD の最新姿勢（XROrigin ローカル座標） */
  readonly transforms: VRTransforms
  /**
   * 現在のフレームの XR 状態と入力ソースから {@link transforms} を更新する。
   *
   * @param xr - Three.js の XR マネージャー。取得できない場合は更新をスキップする。
   * @param fallbackCamera - `xr.isPresenting` が `false` のときに HMD 姿勢として参照するカメラ。
   * @param leftInputSource - 左手側の入力ソース（未接続時は `undefined`）。
   * @param rightInputSource - 右手側の入力ソース（未接続時は `undefined`）。
   */
  update(
    xr: XRManagerLike | null | undefined,
    fallbackCamera: CameraPoseLike,
    leftInputSource: XRInputSource | undefined,
    rightInputSource: XRInputSource | undefined,
  ): void
}

function updateControllerTransform(
  current: ControllerTransform | null,
  inputSource: XRInputSource | undefined,
  frame: XRFrame,
  referenceSpace: XRReferenceSpace,
): ControllerTransform | null {
  if (!inputSource) {
    return null
  }

  const space = getControllerSpace(inputSource)
  if (!space) return current

  let pose: XRPose | undefined
  try {
    pose = frame.getPose(space, referenceSpace)
  } catch {
    // セッション再入場直後、旧セッションの XRSpace が残っている間は前回値を維持してスキップする
    return current
  }
  if (!pose) return current

  // ハンドトラッキングかどうかを判定（hand プロパティが存在すればハンドトラッキング）
  const isHandTracking = !!inputSource.hand
  const target = current ?? createControllerTransform(isHandTracking)
  // コントローラーとハンドの切り替えに追従するため、既存オブジェクトのフラグも更新する
  target.isHandTracking = isHandTracking
  updateTransformFromPose(target, pose)
  return target
}

/**
 * R3F や React に依存しない {@link VRTransformsUpdater} を生成する。
 *
 * @returns 固定の {@link VRTransforms} を保持し、フレームごとにインプレース更新するアップデータ。
 */
export function createVRTransformsUpdater(): VRTransformsUpdater {
  let left: ControllerTransform | null = null
  let right: ControllerTransform | null = null
  let hmd: ControllerTransform | null = null

  // 返却オブジェクトの参照を固定し、GC 負荷と呼び出し側の購読コストを抑える
  const transforms: VRTransforms = {
    leftController: null,
    rightController: null,
    hmd: null,
  }

  const update: VRTransformsUpdater['update'] = (
    xr,
    fallbackCamera,
    leftInputSource,
    rightInputSource,
  ) => {
    if (!xr) return

    const session = xr.getSession()
    if (!session) {
      left = null
      right = null
      hmd = null
      transforms.leftController = null
      transforms.rightController = null
      transforms.hmd = null
      return
    }

    const referenceSpace = xr.getReferenceSpace()
    if (!referenceSpace) return
    const frame = xr.getFrame()
    if (!frame) return

    left = updateControllerTransform(left, leftInputSource, frame, referenceSpace)
    right = updateControllerTransform(right, rightInputSource, frame, referenceSpace)

    if (!hmd) {
      hmd = createControllerTransform(false)
    }
    // XR 提示中は XRManager が現フレームの XROrigin ローカル姿勢を反映済みの xr.getCamera() を参照する
    const xrCamera = xr.isPresenting ? xr.getCamera() : fallbackCamera
    hmd.position.copy(xrCamera.position)
    hmd.rotation.copy(xrCamera.quaternion)

    transforms.leftController = left
    transforms.rightController = right
    transforms.hmd = hmd
  }

  return { transforms, update }
}
