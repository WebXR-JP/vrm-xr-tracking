import { Quaternion, Vector3 } from 'three'
import {
  type AssignedTrackingSource,
  createAssignedTrackingSource,
  type TrackerAssignment,
} from './trackerAssignment.js'
import {
  type DeviceTrackerPose,
  type DeviceTrackingFrame,
  type DeviceTrackingSource,
  type Pose6DoF,
  type RotationOnlyPose,
  TRACKER_ROLES,
  type TrackerRole,
} from './types.js'
import type { XRManagerLike } from './webxrSource.js'

/**
 * xrift-native（Servo）の `XRiftTrackerPose` と構造的に互換な最小インターフェース。
 * `transform` は `xriftGetTrackers()` に渡した参照空間での姿勢。
 */
export interface XRiftTrackerPoseLike {
  /** OpenXR のデバイス名（WiVRn なら `'WiVRn Generic Tracker #1'` など） */
  readonly name: string
  readonly serial: string
  readonly positionValid: boolean
  readonly orientationValid: boolean
  readonly transform: {
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly orientation: {
      readonly x: number
      readonly y: number
      readonly z: number
      readonly w: number
    }
  }
}

/** `xriftGetTrackers` を持つ XRFrame（xrift-native 独自の拡張） */
interface XRiftFrameLike {
  xriftGetTrackers(baseSpace: XRSpace): readonly XRiftTrackerPoseLike[]
}

/** デバイス名 → 部位の表。部位ヒントとして使う */
export type XRiftTrackerRoleMap = Readonly<Record<string, TrackerRole>>

/**
 * WiVRn が PICO Motion Tracker の関節を流す順番に合わせた表。
 * WiVRn の client/xr/pico_body_tracker.h の `joint_whitelist` と同じ順で、
 * サーバー側では `'WiVRn Generic Tracker #1'` から順に割り当てられる。
 */
export const WIVRN_PICO_TRACKER_ROLE_MAP: XRiftTrackerRoleMap = {
  'WiVRn Generic Tracker #1': 'hips',
  'WiVRn Generic Tracker #2': 'leftElbow',
  'WiVRn Generic Tracker #3': 'rightElbow',
  'WiVRn Generic Tracker #4': 'leftKnee',
  'WiVRn Generic Tracker #5': 'rightKnee',
  'WiVRn Generic Tracker #6': 'leftFoot',
  'WiVRn Generic Tracker #7': 'rightFoot',
}

/**
 * `hips=#1,leftFoot=#6` のような指定を、デバイス名 → 部位の表にする。
 * `#N` は `'WiVRn Generic Tracker #N'` の略。それ以外はデバイス名そのもの。
 *
 * @throws 書式が違う項目や、知らない部位名があるとき。
 */
export function parseTrackerRoleMapSpec(spec: string): Record<string, TrackerRole> {
  const map: Record<string, TrackerRole> = {}
  for (const entry of spec.split(',')) {
    const trimmed = entry.trim()
    if (trimmed === '') continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) throw new Error(`invalid role map entry: "${trimmed}"`)
    const role = trimmed.slice(0, eq).trim()
    const device = trimmed.slice(eq + 1).trim()
    if (!(TRACKER_ROLES as readonly string[]).includes(role)) {
      throw new Error(`unknown role: "${role}"`)
    }
    const name = /^#\d+$/.test(device) ? `WiVRn Generic Tracker ${device}` : device
    map[name] = role as TrackerRole
  }
  return map
}

/** XRFrame が xrift-native のトラッカー API（`xriftGetTrackers`）を持つか */
export function hasXRiftNativeTrackers(frame: XRFrame | null | undefined): boolean {
  return frame != null && typeof (frame as Partial<XRiftFrameLike>).xriftGetTrackers === 'function'
}

/** {@link createXRiftNativeDeviceSource} の設定 */
export interface XRiftNativeDeviceSourceOptions {
  /**
   * ソースの識別名。
   *
   * @defaultValue `'xrift-native'`
   */
  readonly id?: string
  /** 現在の XR マネージャー（three の `renderer.xr`）を取得する関数 */
  readonly getXR: () => XRManagerLike | null | undefined
  /**
   * デバイス名 → 部位の表、またはその取得関数。表にあるデバイスには部位ヒントを付ける。
   *
   * @defaultValue `WIVRN_PICO_TRACKER_ROLE_MAP`
   */
  readonly roleMap?: XRiftTrackerRoleMap | (() => XRiftTrackerRoleMap)
}

/** {@link createXRiftNativeDeviceSource} の戻り値 */
export interface XRiftNativeDeviceSource extends DeviceTrackingSource {
  /** 直近の `sample()` で `XRFrame.xriftGetTrackers` が使えたか */
  isAvailable(): boolean
}

const MIN_QUAT_LENGTH_SQ = 1e-6

/**
 * デバイスのキー。
 *
 * ADR: 名前とシリアルを組にする。VIVE Tracker などは名前が共通でシリアルで区別され、
 * WiVRn の Generic Tracker は名前の番号で区別される（シリアルが台ごとに違うかは未確認）ため、片方だけでは重なりうる。
 */
function deviceKey(pose: XRiftTrackerPoseLike): string {
  return pose.serial === '' ? pose.name : `${pose.name} (${pose.serial})`
}

interface DeviceSlot {
  readonly position: Vector3
  readonly rotation: Quaternion
  readonly pose6: Pose6DoF
  readonly rotOnly: RotationOnlyPose
}

function createDeviceSlot(): DeviceSlot {
  const position = new Vector3()
  const rotation = new Quaternion()
  return {
    position,
    rotation,
    pose6: { position, rotation },
    rotOnly: { position: null, rotation },
  }
}

/**
 * xrift-native の `XRFrame.xriftGetTrackers()`（OpenXR の `XR_MNDX_xdev_space`）から、
 * 部位を決めずにトラッカーの姿勢をデバイス単位で読む入力ソースを生成する。
 *
 * @param options - XR マネージャー取得関数と、部位ヒントにするデバイス名 → 部位の表。
 * @returns デバイス単位の入力ソース。API が無いブラウザ、XR の外では `sample()` が `null` を返す。
 * @remarks
 * - デバイスのキーはデバイス名とシリアルの組。同じキーのデバイスが複数あれば先の 1 台だけ返す
 * - `sample()` のたびに現在の XRFrame から three の参照空間で姿勢を取るので、HMD・コントローラーと同じ座標・同じフレームの値になる
 * - 向きが無効なデバイスは返さない（WiVRn は体のデータがまだ届いていないとき向きを無効にする）
 * - 返却するフレームと姿勢はインスタンス固有のバッファで、毎フレーム書き換わる
 */
export function createXRiftNativeDeviceSource(
  options: XRiftNativeDeviceSourceOptions,
): XRiftNativeDeviceSource {
  const id = options.id ?? 'xrift-native'
  const slots: DeviceSlot[] = []
  const devices: DeviceTrackerPose[] = []
  const frame: DeviceTrackingFrame = { devices }
  let available = false

  const resolveRoleMap = (): XRiftTrackerRoleMap => {
    const option = options.roleMap
    if (typeof option === 'function') return option()
    return option ?? WIVRN_PICO_TRACKER_ROLE_MAP
  }

  const sample = (): DeviceTrackingFrame | null => {
    const xr = options.getXR()
    const xrFrame = xr?.isPresenting ? xr.getFrame() : null
    const referenceSpace = xr?.getReferenceSpace() ?? null
    if (!xrFrame || !referenceSpace || !hasXRiftNativeTrackers(xrFrame)) {
      available = false
      return null
    }
    available = true

    let poses: readonly XRiftTrackerPoseLike[]
    try {
      // ADR: hasXRiftNativeTrackers で xriftGetTrackers の存在を確かめた XRFrame なので XRiftFrameLike とみなせる
      poses = (xrFrame as unknown as XRiftFrameLike).xriftGetTrackers(referenceSpace)
    } catch {
      // セッション終了直後などフレーム外の呼び出し。このフレームは外す
      return null
    }

    const roleMap = resolveRoleMap()
    devices.length = 0
    for (const pose of poses) {
      if (!pose.orientationValid) continue
      const key = deviceKey(pose)
      if (devices.some((device) => device.key === key)) continue
      const { position: p, orientation: o } = pose.transform
      const slot = slots[devices.length] ?? createDeviceSlot()
      slots[devices.length] = slot
      slot.rotation.set(o.x, o.y, o.z, o.w)
      if (slot.rotation.lengthSq() < MIN_QUAT_LENGTH_SQ) continue
      slot.rotation.normalize()
      slot.position.set(p.x, p.y, p.z)
      devices.push({
        key,
        name: pose.name,
        pose: pose.positionValid ? slot.pose6 : slot.rotOnly,
        roleHint: roleMap[pose.name],
      })
    }
    return frame
  }

  return { id, sample, isAvailable: () => available }
}

/** {@link createXRiftNativeTrackerSource} の設定 */
export interface XRiftNativeTrackerSourceOptions extends XRiftNativeDeviceSourceOptions {
  /**
   * 毎フレーム読むトラッカーの割り当て。省略時は `roleMap` の部位ヒントだけで部位を決める。
   */
  readonly getAssignment?: () => TrackerAssignment | null
}

/** {@link createXRiftNativeTrackerSource} の戻り値 */
export interface XRiftNativeTrackerSource extends AssignedTrackingSource {
  /** 直近の `sample()` で `XRFrame.xriftGetTrackers` が使えたか */
  isAvailable(): boolean
}

/**
 * xrift-native の `XRFrame.xriftGetTrackers()` から、WebSocket などの中継なしで外部 FBT トラッカーの姿勢を部位単位で読む入力ソースを生成する。
 *
 * @param options - XR マネージャー取得関数、部位ヒントの表、割り当て。
 * @returns {@link createXRiftNativeDeviceSource} を {@link createAssignedTrackingSource} で部位に当てたソース。
 * @remarks
 * 回転はトラッカー本体の向き（T ポーズで単位回転とは限らない）なので、
 * {@link createCalibratedTrackingSource} で包んでキャリブレーションしてから使う。
 */
export function createXRiftNativeTrackerSource(
  options: XRiftNativeTrackerSourceOptions,
): XRiftNativeTrackerSource {
  const devices = createXRiftNativeDeviceSource(options)
  const assigned = createAssignedTrackingSource(devices, options.getAssignment)
  return { ...assigned, isAvailable: devices.isAvailable }
}
