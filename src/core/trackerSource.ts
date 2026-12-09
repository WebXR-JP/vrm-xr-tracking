import { Quaternion, Vector3 } from 'three'
import { SPREAD_FINGERS } from './fingerSpread.js'
import { FINGER_NAMES } from './handFingerCurl.js'
import {
  type FingerCurlData,
  type FingerCurls,
  type FingerSpread,
  type Pose6DoF,
  type PositionOnlyPose,
  type RotationOnlyPose,
  TRACKER_ROLES,
  type TrackerPose,
  type TrackerRole,
  type TrackingFrame,
  type TrackingInputSource,
} from './types.js'

/** {@link createTrackerSource} の設定 */
export interface TrackerSourceOptions {
  /** ソースの識別名（例: `'slimevr'`, `'osc'`, `'simulation'`） */
  readonly id: string
  /**
   * 最後の更新からこの秒数以上経過した部位を自動的に非アクティブにする（ステール判定）。
   * 省略または 0 以下の場合はタイムアウトしない。
   */
  readonly staleTimeoutSeconds?: number
}

/** 外部トラッカーやシミュレーション等から push 型で姿勢・指データを流し込めるソース */
export interface TrackerSource extends TrackingInputSource {
  /**
   * 指定した部位の姿勢を設定する（6DoF・回転のみ・位置のみのいずれも可）。
   * 位置と回転の両方に `null` を渡した場合は {@link clearTracker} と同様に部位を削除する。
   *
   * @param role - 対象の身体部位ロール。
   * @param position - トラッキング空間ローカル位置（m）、または位置を持たない場合は `null`。
   * @param rotation - 正規化済み回転、または回転を持たない場合は `null`。
   */
  setTracker(role: TrackerRole, position: Vector3 | null, rotation: Quaternion | null): void
  /** 指定した部位の姿勢を削除する */
  clearTracker(role: TrackerRole): void
  /**
   * 指の曲がり・開きを設定する。`null` を渡すと指データを削除する。
   * 渡されたオブジェクトは内部バッファへディープコピーされる。
   */
  setFingers(data: FingerCurlData | null): void
  /** すべての部位と指データを削除する */
  clearAll(): void
}

interface TrackerSlot {
  active: boolean
  hasPosition: boolean
  hasRotation: boolean
  lastUpdatedSeconds: number
  readonly position: Vector3
  readonly rotation: Quaternion
  readonly pose6: Pose6DoF
  readonly rotOnly: RotationOnlyPose
  readonly posOnly: PositionOnlyPose
}

function createSlot(): TrackerSlot {
  const position = new Vector3()
  const rotation = new Quaternion()
  return {
    active: false,
    hasPosition: false,
    hasRotation: false,
    lastUpdatedSeconds: 0,
    position,
    rotation,
    pose6: { position, rotation },
    rotOnly: { position: null, rotation },
    posOnly: { position, rotation: null },
  }
}

function resolveSlotPose(slot: TrackerSlot): TrackerPose | undefined {
  if (!slot.active) return undefined
  if (slot.hasPosition && slot.hasRotation) return slot.pose6
  if (slot.hasRotation) return slot.rotOnly
  if (slot.hasPosition) return slot.posOnly
  return undefined
}

function createCurlsBuffer(): FingerCurls {
  return { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 }
}

function createSpreadBuffer(): FingerSpread {
  return { index: 0, ring: 0, little: 0 }
}

/**
 * 外部 FBT トラッカー（WebSocket / OSC / SlimeVR / BLE 等）やテスト・シミュレーション向けに、
 * push 型で部位姿勢と指データを書き込める {@link TrackerSource} を生成する。
 *
 * @param options - ソース ID と任意のステールタイムアウト設定。
 * @returns ゼロアロケーションのバッファを持つトラッカーソース。
 */
export function createTrackerSource(options: TrackerSourceOptions): TrackerSource {
  const { id, staleTimeoutSeconds } = options
  const hasTimeout =
    typeof staleTimeoutSeconds === 'number' &&
    Number.isFinite(staleTimeoutSeconds) &&
    staleTimeoutSeconds > 0

  // ADR: 直後の TRACKER_ROLES ループで全ロール分のスロットを初期化する。
  const slots = {} as Record<TrackerRole, TrackerSlot>
  for (const role of TRACKER_ROLES) {
    slots[role] = createSlot()
  }

  const curlsBuffer: Record<'left' | 'right', FingerCurls> = {
    left: createCurlsBuffer(),
    right: createCurlsBuffer(),
  }
  const spreadBuffer: Record<'left' | 'right', FingerSpread> = {
    left: createSpreadBuffer(),
    right: createSpreadBuffer(),
  }
  const fingerData: FingerCurlData = { fingers: {}, spread: {} }
  const trackers: Partial<Record<TrackerRole, TrackerPose>> = {}
  const frameResult: {
    trackers: Partial<Record<TrackerRole, TrackerPose>>
    fingers?: FingerCurlData
  } = { trackers }

  let elapsedSeconds = 0
  let hasFingers = false

  const clearTracker = (role: TrackerRole): void => {
    const slot = slots[role]
    slot.active = false
    slot.hasPosition = false
    slot.hasRotation = false
    delete trackers[role]
  }

  const setTracker = (
    role: TrackerRole,
    position: Vector3 | null,
    rotation: Quaternion | null,
  ): void => {
    if (!position && !rotation) {
      clearTracker(role)
      return
    }
    const slot = slots[role]
    if (position) {
      slot.position.copy(position)
      slot.hasPosition = true
    } else {
      slot.hasPosition = false
    }
    if (rotation) {
      slot.rotation.copy(rotation)
      slot.hasRotation = true
    } else {
      slot.hasRotation = false
    }
    slot.active = true
    slot.lastUpdatedSeconds = elapsedSeconds
  }

  const setFingers = (data: FingerCurlData | null): void => {
    if (!data) {
      delete fingerData.fingers.left
      delete fingerData.fingers.right
      if (fingerData.spread) {
        delete fingerData.spread.left
        delete fingerData.spread.right
      }
      hasFingers = false
      return
    }

    let anySide = false
    for (const side of ['left', 'right'] as const) {
      const srcCurls = data.fingers[side]
      if (srcCurls) {
        const dstCurls = curlsBuffer[side]
        for (const finger of FINGER_NAMES) {
          dstCurls[finger] = srcCurls[finger]
        }
        fingerData.fingers[side] = dstCurls
        anySide = true
      } else {
        delete fingerData.fingers[side]
      }

      const srcSpread = data.spread?.[side]
      if (srcSpread && fingerData.spread) {
        const dstSpread = spreadBuffer[side]
        for (const finger of SPREAD_FINGERS) {
          dstSpread[finger] = srcSpread[finger]
        }
        fingerData.spread[side] = dstSpread
      } else if (fingerData.spread) {
        delete fingerData.spread[side]
      }
    }
    hasFingers = anySide
  }

  const clearAll = (): void => {
    for (const role of TRACKER_ROLES) {
      clearTracker(role)
    }
    setFingers(null)
  }

  const sample = (delta: number): TrackingFrame | null => {
    if (Number.isFinite(delta) && delta > 0) {
      elapsedSeconds += delta
    }

    let activeCount = 0
    for (const role of TRACKER_ROLES) {
      const slot = slots[role]
      if (!slot.active) {
        delete trackers[role]
        continue
      }
      if (hasTimeout && elapsedSeconds - slot.lastUpdatedSeconds >= staleTimeoutSeconds) {
        clearTracker(role)
        continue
      }
      const pose = resolveSlotPose(slot)
      if (pose) {
        trackers[role] = pose
        activeCount++
      } else {
        delete trackers[role]
      }
    }

    if (activeCount === 0 && !hasFingers) {
      frameResult.fingers = undefined
      return null
    }
    frameResult.fingers = hasFingers ? fingerData : undefined
    return frameResult
  }

  return {
    id,
    sample,
    setTracker,
    clearTracker,
    setFingers,
    clearAll,
  }
}
