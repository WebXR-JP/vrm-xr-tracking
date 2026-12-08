import { Quaternion, Vector3 } from 'three'
import { createTrackerSource } from './trackerSource.js'
import {
  TRACKER_ROLES,
  type TrackerRole,
  type TrackingFrame,
  type TrackingInputSource,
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

/** デバイス名 → 部位の表 */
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

/** {@link createXRiftNativeTrackerSource} の設定 */
export interface XRiftNativeTrackerSourceOptions {
  /**
   * ソースの識別名。
   *
   * @defaultValue `'xrift-native'`
   */
  readonly id?: string
  /** 現在の XR マネージャー（three の `renderer.xr`）を取得する関数 */
  readonly getXR: () => XRManagerLike | null | undefined
  /**
   * デバイス名 → 部位の表、またはその取得関数。表に無いデバイスは使わない。
   *
   * @defaultValue `WIVRN_PICO_TRACKER_ROLE_MAP`
   */
  readonly roleMap?: XRiftTrackerRoleMap | (() => XRiftTrackerRoleMap)
}

/** {@link createXRiftNativeTrackerSource} の戻り値 */
export interface XRiftNativeTrackerSource extends TrackingInputSource {
  /** 直近の `sample()` で `XRFrame.xriftGetTrackers` が使えたか */
  isAvailable(): boolean
}

const MIN_QUAT_LENGTH_SQ = 1e-6

/**
 * xrift-native の `XRFrame.xriftGetTrackers()`（OpenXR の `XR_MNDX_xdev_space`）から、
 * WebSocket などの中継なしで外部 FBT トラッカーの姿勢を読む入力ソースを生成する。
 *
 * @param options - XR マネージャー取得関数とデバイス名 → 部位の表。
 * @returns 入力ソース。API が無いブラウザ、XR の外では `sample()` が `null` を返す。
 * @remarks
 * - `sample()` のたびに現在の XRFrame から three の参照空間で姿勢を取るので、
 *   {@link createWebXRTrackingSource} の HMD・コントローラーと同じ座標・同じフレームの値になる。
 * - 回転はトラッカー本体の向きそのもの（T ポーズで単位回転とは限らない）。
 *   {@link createCalibratedTrackingSource} で包んでキャリブレーションしてから使う。
 * - 向きが無効なデバイスは使わない（WiVRn は体のデータがまだ届いていないとき向きを無効にする）。
 * - 返却される {@link TrackingFrame} はインスタンス固有のバッファを毎フレームインプレース更新する。
 */
export function createXRiftNativeTrackerSource(
  options: XRiftNativeTrackerSourceOptions,
): XRiftNativeTrackerSource {
  const id = options.id ?? 'xrift-native'
  const inner = createTrackerSource({ id })
  const tempPos = new Vector3()
  const tempRot = new Quaternion()
  const seen = new Set<TrackerRole>()
  let available = false

  const resolveRoleMap = (): XRiftTrackerRoleMap => {
    const option = options.roleMap
    if (typeof option === 'function') return option()
    return option ?? WIVRN_PICO_TRACKER_ROLE_MAP
  }

  const sample = (delta: number): TrackingFrame | null => {
    const xr = options.getXR()
    const frame = xr?.isPresenting ? xr.getFrame() : null
    const referenceSpace = xr?.getReferenceSpace() ?? null
    if (!frame || !referenceSpace || !hasXRiftNativeTrackers(frame)) {
      available = false
      inner.clearAll()
      return null
    }
    available = true

    let poses: readonly XRiftTrackerPoseLike[]
    try {
      poses = (frame as unknown as XRiftFrameLike).xriftGetTrackers(referenceSpace)
    } catch {
      // セッション終了直後などフレーム外の呼び出し。このフレームは外す
      inner.clearAll()
      return null
    }

    const roleMap = resolveRoleMap()
    seen.clear()
    for (const pose of poses) {
      const role = roleMap[pose.name]
      if (role === undefined || !pose.orientationValid) continue
      const { position: p, orientation: o } = pose.transform
      tempRot.set(o.x, o.y, o.z, o.w)
      if (tempRot.lengthSq() < MIN_QUAT_LENGTH_SQ) continue
      tempRot.normalize()
      const pos = pose.positionValid ? tempPos.set(p.x, p.y, p.z) : null
      inner.setTracker(role, pos, tempRot)
      seen.add(role)
    }
    for (const role of TRACKER_ROLES) {
      if (!seen.has(role)) inner.clearTracker(role)
    }
    return inner.sample(delta)
  }

  return {
    id,
    sample,
    isAvailable: () => available,
    dispose: () => inner.clearAll(),
  }
}
