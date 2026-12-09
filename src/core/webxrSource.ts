import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import {
  type ControllerFingerSynthesizer,
  readControllerFingers,
  synthesizeControllerFingers,
} from './controllerFingers.js'
import { readHandFingers } from './handFingerCurl.js'
import type {
  FingerCurlData,
  FingerCurls,
  FingerSpread,
  Pose6DoF,
  TrackerRole,
  TrackingFrame,
  TrackingInputSource,
} from './types.js'
import { VRM_FACING_OFFSET } from './vrIK.js'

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
 * コントローラーの握りの中心（`gripSpace` 原点）から手首ボーン位置までの既定オフセット（m）。
 * 成人平均の手首〜中指付け根長（0.08m）× 握り位置比率（0.75）に由来する調整値。
 */
export const DEFAULT_GRIP_TO_WRIST_OFFSET = 0.06

/**
 * WebXR コントローラー（`gripSpace`）の姿勢から VRM 1.0 手ボーンへの回転オフセット。
 * VRM 1.0 アバターが `+Z` 向きのため、Y 軸の回転は左 45°・右 -45°。
 */
export const CONTROLLER_ROTATION_OFFSET_LEFT = new Quaternion().setFromEuler(
  new Euler(Math.PI, Math.PI / 4, -Math.PI / 2, 'ZYX'),
)
export const CONTROLLER_ROTATION_OFFSET_RIGHT = new Quaternion().setFromEuler(
  new Euler(Math.PI, -Math.PI / 4, Math.PI / 2, 'ZYX'),
)

const _basis = new Matrix4()
function quatFromBasis(x: Vector3, y: Vector3, z: Vector3): Quaternion {
  return new Quaternion().setFromRotationMatrix(_basis.makeBasis(x, y, z))
}

/**
 * T ポーズ（ユーザーは `-Z` 向き、腕を真横・手のひらを下）での WebXR `wrist` ジョイントの向き。
 * WebXR Hand Input 仕様に基づき、`-Z` が指先方向、`-Y` が手のひらの外向き。
 */
export const TPOSE_WRIST_RIGHT = quatFromBasis(
  new Vector3(0, 0, 1),
  new Vector3(0, 1, 0),
  new Vector3(-1, 0, 0),
)
export const TPOSE_WRIST_LEFT = quatFromBasis(
  new Vector3(0, 0, -1),
  new Vector3(0, 1, 0),
  new Vector3(1, 0, 0),
)

// WebXR wrist 回転から正規化座標（T ポーズで単位クォータニオン）への変換オフセット
const WEBXR_WRIST_TO_CANONICAL_LEFT = TPOSE_WRIST_LEFT.clone().invert()
const WEBXR_WRIST_TO_CANONICAL_RIGHT = TPOSE_WRIST_RIGHT.clone().invert()

// WebXR gripSpace 回転から正規化座標（T ポーズで単位クォータニオン）への変換オフセット
// 下流で VRM_FACING_OFFSET (Ry(π)) を右掛けした際に CONTROLLER_ROTATION_OFFSET_* と一致するよう打ち消しておく
const WEBXR_GRIP_TO_CANONICAL_LEFT =
  CONTROLLER_ROTATION_OFFSET_LEFT.clone().multiply(VRM_FACING_OFFSET)
const WEBXR_GRIP_TO_CANONICAL_RIGHT =
  CONTROLLER_ROTATION_OFFSET_RIGHT.clone().multiply(VRM_FACING_OFFSET)

const _gripShift = new Vector3()

/**
 * WebXR ハンドトラッキングの `wrist` ジョイント回転を正規化座標（T ポーズで単位クォータニオン）に変換する。
 *
 * @param wristQuat - WebXR `wrist` ジョイントの回転。
 * @param side - 左右の手。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns 正規化済みの回転クォータニオン。
 */
export function normalizeWebXRHandRotation(
  wristQuat: Quaternion,
  side: 'left' | 'right',
  out: Quaternion = new Quaternion(),
): Quaternion {
  return out
    .copy(wristQuat)
    .multiply(side === 'left' ? WEBXR_WRIST_TO_CANONICAL_LEFT : WEBXR_WRIST_TO_CANONICAL_RIGHT)
}

/**
 * WebXR コントローラーの `gripSpace` 回転を正規化座標（T ポーズで単位クォータニオン）に変換する。
 *
 * @param gripQuat - WebXR `gripSpace` の回転。
 * @param side - 左右の手。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns 正規化済みの回転クォータニオン。
 */
export function normalizeWebXRControllerRotation(
  gripQuat: Quaternion,
  side: 'left' | 'right',
  out: Quaternion = new Quaternion(),
): Quaternion {
  return out
    .copy(gripQuat)
    .multiply(side === 'left' ? WEBXR_GRIP_TO_CANONICAL_LEFT : WEBXR_GRIP_TO_CANONICAL_RIGHT)
}

/**
 * 握りの中心位置（`gripSpace` 原点）を手首位置へ戻すオフセットを適用する。
 *
 * @param gripPos - 握りの中心の位置（トラッキング空間ローカル、m）。
 * @param canonicalRot - 正規化済みの手の回転。
 * @param side - 左右の手。
 * @param offset - 手首までの距離（m）。`0` のときは位置をそのまま返す。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns 手首位置（トラッキング空間ローカル、m）。
 */
export function applyGripToWristOffset(
  gripPos: Vector3,
  canonicalRot: Quaternion,
  side: 'left' | 'right',
  offset: number,
  out: Vector3 = new Vector3(),
): Vector3 {
  if (offset === 0) return out.copy(gripPos)
  // T ポーズ（canonicalRot = I）で左手は -X・右手は +X へ伸びるため、手首はそれぞれ体側（+X / -X）にある
  _gripShift.set(side === 'left' ? offset : -offset, 0, 0).applyQuaternion(canonicalRot)
  return out.copy(gripPos).add(_gripShift)
}

/** {@link createWebXRTrackingSource} の設定 */
export interface WebXRTrackingSourceOptions {
  /**
   * ソースの識別名。
   *
   * @defaultValue `'webxr'`
   */
  readonly id?: string
  /** 現在の XR マネージャーを取得する関数 */
  readonly getXR: () => XRManagerLike | null | undefined
  /** `xr.isPresenting` が `false` のときに HMD 姿勢として参照するカメラ取得関数 */
  readonly getFallbackCamera?: () => CameraPoseLike | null | undefined
  /**
   * コントローラーの握りの中心から手首へ戻す距離（m）、またはその取得関数。`0` で無効。
   *
   * @defaultValue `DEFAULT_GRIP_TO_WRIST_OFFSET` (`0.06`)
   */
  readonly gripToWristOffset?: number | (() => number)
  /**
   * ハンドトラッキング（`XRHand`）から指の曲がり・開きを読み取るか。
   *
   * @defaultValue `true`
   */
  readonly readHandFingers?: boolean
  /**
   * コントローラーのボタン・タッチ状態から指の曲がりを合成する関数。`false` を渡すとコントローラー時は指を生成しない。
   *
   * @defaultValue `synthesizeControllerFingers`
   */
  readonly controllerFingers?: ControllerFingerSynthesizer | false
}

/**
 * `space` の姿勢を取得する。`space` が無い・姿勢が無効・例外のときは `undefined`。
 * セッション再入場直後、旧セッションの XRSpace が残っている間は `getPose` が例外を投げる。
 */
function locatePose(
  xrFrame: XRFrame,
  space: XRSpace | null | undefined,
  referenceSpace: XRReferenceSpace,
): XRPose | undefined {
  if (!space) return undefined
  try {
    return xrFrame.getPose(space, referenceSpace) ?? undefined
  } catch {
    return undefined
  }
}

function createPoseBuffer(): { position: Vector3; rotation: Quaternion } {
  return { position: new Vector3(), rotation: new Quaternion() }
}

function createFingerCurlsBuffer(): FingerCurls {
  return { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 }
}

function createFingerSpreadBuffer(): FingerSpread {
  return { index: 0, ring: 0, little: 0 }
}

/**
 * WebXR セッションから HMD・左右の手（ハンドトラッキング優先、コントローラーフォールバック）および指入力を
 * 読み取り、正規化済み {@link TrackingFrame} を供給する {@link TrackingInputSource} を生成する。
 *
 * @param options - XR マネージャー取得関数やオフセット等の設定。
 * @returns WebXR 入力ソース。XR セッション外では `sample()` が `null` を返す。
 * @remarks
 * 返却される {@link TrackingFrame} と内部の姿勢・指オブジェクトはインスタンス固有のバッファを
 * 毎フレームインプレース更新する。
 */
export function createWebXRTrackingSource(
  options: WebXRTrackingSourceOptions,
): TrackingInputSource {
  const id = options.id ?? 'webxr'
  const trackers: Partial<Record<TrackerRole, Pose6DoF>> = {}
  const handBuffers: Record<'left' | 'right', { position: Vector3; rotation: Quaternion }> = {
    left: createPoseBuffer(),
    right: createPoseBuffer(),
  }
  const headBuffer = createPoseBuffer()
  const hasSidePose: Record<'left' | 'right', boolean> = { left: false, right: false }

  const fingerCurlsBuffer: Record<'left' | 'right', FingerCurls> = {
    left: createFingerCurlsBuffer(),
    right: createFingerCurlsBuffer(),
  }
  const fingerSpreadBuffer: Record<'left' | 'right', FingerSpread> = {
    left: createFingerSpreadBuffer(),
    right: createFingerSpreadBuffer(),
  }
  const handFingersOut: Record<'left' | 'right', { curls: FingerCurls; spread: FingerSpread }> = {
    left: { curls: fingerCurlsBuffer.left, spread: fingerSpreadBuffer.left },
    right: { curls: fingerCurlsBuffer.right, spread: fingerSpreadBuffer.right },
  }
  const fingerData: FingerCurlData = { fingers: {}, spread: {} }
  const frameResult: {
    trackers: Partial<Record<TrackerRole, Pose6DoF>>
    fingers?: FingerCurlData
  } = { trackers }

  let hasValidFrame = false

  const clearSideFingers = (side: 'left' | 'right'): void => {
    delete fingerData.fingers[side]
    if (fingerData.spread) delete fingerData.spread[side]
  }

  const clearAllState = (): void => {
    delete trackers.head
    delete trackers.leftHand
    delete trackers.rightHand
    hasSidePose.left = false
    hasSidePose.right = false
    clearSideFingers('left')
    clearSideFingers('right')
    frameResult.fingers = undefined
    hasValidFrame = false
  }

  const resolveGripOffset = (): number => {
    const raw =
      typeof options.gripToWristOffset === 'function'
        ? options.gripToWristOffset()
        : (options.gripToWristOffset ?? DEFAULT_GRIP_TO_WRIST_OFFSET)
    return Number.isFinite(raw) ? raw : 0
  }

  const updateSide = (
    side: 'left' | 'right',
    inputSource: XRInputSource | undefined,
    xrFrame: XRFrame,
    referenceSpace: XRReferenceSpace,
    gripOffset: number,
  ): void => {
    const role: TrackerRole = side === 'left' ? 'leftHand' : 'rightHand'
    if (!inputSource) {
      delete trackers[role]
      hasSidePose[side] = false
      clearSideFingers(side)
      return
    }

    // Servo（xrift-native）など、コントローラーの入力ソースにも XRHand を付ける実装がある。
    // コントローラーを握っていて手首の関節が取れないフレームは、gripSpace の姿勢へ切り替える。
    const hand = inputSource.hand ?? null
    const wristPose = hand ? locatePose(xrFrame, hand.get('wrist'), referenceSpace) : undefined
    const usedHand = wristPose !== undefined
    const pose = wristPose ?? locatePose(xrFrame, inputSource.gripSpace, referenceSpace)
    if (pose) {
      const buffer = handBuffers[side]
      const pos = pose.transform.position
      const ori = pose.transform.orientation
      buffer.rotation.set(ori.x, ori.y, ori.z, ori.w)
      buffer.position.set(pos.x, pos.y, pos.z)

      if (usedHand) {
        normalizeWebXRHandRotation(buffer.rotation, side, buffer.rotation)
      } else {
        normalizeWebXRControllerRotation(buffer.rotation, side, buffer.rotation)
        applyGripToWristOffset(buffer.position, buffer.rotation, side, gripOffset, buffer.position)
      }

      trackers[role] = buffer
      hasSidePose[side] = true
    } else if (!hasSidePose[side]) {
      delete trackers[role]
    }

    // 指の読み取り（ハンドトラッキングまたはコントローラーボタンからの合成）
    // 手首が取れずグリップへ切り替えたフレームは、コントローラーのボタンから指を合成する
    if (hand && (usedHand || !inputSource.gamepad)) {
      if (
        options.readHandFingers !== false &&
        readHandFingers(xrFrame, hand, referenceSpace, side, handFingersOut[side])
      ) {
        fingerData.fingers[side] = fingerCurlsBuffer[side]
        if (fingerData.spread) fingerData.spread[side] = fingerSpreadBuffer[side]
      } else {
        clearSideFingers(side)
      }
      return
    }

    if (options.controllerFingers !== false) {
      const synthesizer = options.controllerFingers ?? synthesizeControllerFingers
      if (readControllerFingers(inputSource.gamepad, fingerCurlsBuffer[side], synthesizer)) {
        fingerData.fingers[side] = fingerCurlsBuffer[side]
        if (fingerData.spread) delete fingerData.spread[side]
        return
      }
    }
    clearSideFingers(side)
  }

  const sample: TrackingInputSource['sample'] = () => {
    const xr = options.getXR()
    if (!xr) return null

    const session = xr.getSession()
    if (!session) {
      clearAllState()
      return null
    }

    const referenceSpace = xr.getReferenceSpace()
    const xrFrame = xr.getFrame()
    if (!referenceSpace || !xrFrame) {
      return hasValidFrame ? frameResult : null
    }

    // 同じ側にハンドとコントローラーの両方がある場合はハンドを優先する
    let leftSource: XRInputSource | undefined
    let rightSource: XRInputSource | undefined
    for (const source of session.inputSources) {
      if (source.handedness === 'left') {
        if (!leftSource || (source.hand && !leftSource.hand)) leftSource = source
      } else if (source.handedness === 'right') {
        if (!rightSource || (source.hand && !rightSource.hand)) rightSource = source
      }
    }

    const gripOffset = resolveGripOffset()
    updateSide('left', leftSource, xrFrame, referenceSpace, gripOffset)
    updateSide('right', rightSource, xrFrame, referenceSpace, gripOffset)

    const cameraPose = xr.isPresenting ? xr.getCamera() : options.getFallbackCamera?.()
    if (cameraPose) {
      headBuffer.position.copy(cameraPose.position)
      headBuffer.rotation.copy(cameraPose.quaternion)
      trackers.head = headBuffer
    } else {
      delete trackers.head
    }

    frameResult.fingers =
      fingerData.fingers.left || fingerData.fingers.right ? fingerData : undefined
    hasValidFrame = true
    return frameResult
  }

  return { id, sample }
}
