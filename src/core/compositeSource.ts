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

/** {@link createCompositeTrackingSource} の入力エントリ */
export type CompositeTrackingSourceEntry =
  | TrackingInputSource
  | {
      readonly source: TrackingInputSource
      /** 採用を許可する部位ロール。省略時はすべての部位を対象にする。 */
      readonly roles?: readonly TrackerRole[]
      /**
       * 指データ（`fingers`）を合成対象に含めるか。
       *
       * @defaultValue `true`
       */
      readonly includeFingers?: boolean
    }

interface NormalizedEntry {
  readonly source: TrackingInputSource
  readonly roles: readonly TrackerRole[] | undefined
  readonly includeFingers: boolean
}

interface CompositeSlot {
  readonly position: Vector3
  readonly rotation: Quaternion
  readonly pose6: Pose6DoF
  readonly rotOnly: RotationOnlyPose
  readonly posOnly: PositionOnlyPose
}

function createCompositeSlot(): CompositeSlot {
  const position = new Vector3()
  const rotation = new Quaternion()
  return {
    position,
    rotation,
    pose6: { position, rotation },
    rotOnly: { position: null, rotation },
    posOnly: { position, rotation: null },
  }
}

function copyPoseIntoSlot(slot: CompositeSlot, src: TrackerPose): TrackerPose {
  if (src.position && src.rotation) {
    slot.position.copy(src.position)
    slot.rotation.copy(src.rotation)
    return slot.pose6
  }
  if (src.rotation) {
    slot.rotation.copy(src.rotation)
    return slot.rotOnly
  }
  slot.position.copy(src.position)
  return slot.posOnly
}

function isTrackingInputSource(entry: CompositeTrackingSourceEntry): entry is TrackingInputSource {
  return 'sample' in entry
}

function normalizeEntry(entry: CompositeTrackingSourceEntry): NormalizedEntry {
  if (isTrackingInputSource(entry)) {
    return { source: entry, roles: undefined, includeFingers: true }
  }
  return {
    source: entry.source,
    roles: entry.roles,
    includeFingers: entry.includeFingers !== false,
  }
}

function createCurlsBuffer(): FingerCurls {
  return { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 }
}

function createSpreadBuffer(): FingerSpread {
  return { index: 0, ring: 0, little: 0 }
}

/**
 * 複数の {@link TrackingInputSource} を配列先頭から優先（先勝ち）で合成する単一ソースを生成する。
 *
 * @param entries - 優先度順の入力ソース配列、またはフレームごとにエントリ配列を返す関数。
 * @param id - 合成ソースの識別名。既定は `'composite'`。
 * @returns 合成された {@link TrackingInputSource}。
 * @remarks
 * - すべての入力ソースに対して毎フレーム `sample(delta)` を呼び出すため、非アクティブソースの内部タイマーも進む。
 * - 同一部位に対する異種ソース間の `position` / `rotation` 個別混合は行わず、部位単位の先勝ちで採用する。
 * - 指データは左右（`'left'` / `'right'`）単位で先勝ち採用する。
 */
export function createCompositeTrackingSource(
  entries:
    | readonly CompositeTrackingSourceEntry[]
    | (() => readonly CompositeTrackingSourceEntry[]),
  id = 'composite',
): TrackingInputSource {
  // ADR: 直後の TRACKER_ROLES ループで全ロール分のスロットを初期化する。
  const slots = {} as Record<TrackerRole, CompositeSlot>
  for (const role of TRACKER_ROLES) {
    slots[role] = createCompositeSlot()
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

  // フレームごとの一時配列を再利用してアロケーションを抑える
  const sampledBuffer: { entry: NormalizedEntry; frame: TrackingFrame | null }[] = []

  const sample: TrackingInputSource['sample'] = (delta) => {
    const rawEntries = typeof entries === 'function' ? entries() : entries
    sampledBuffer.length = 0

    let anyActive = false
    for (let i = 0; i < rawEntries.length; i++) {
      const entry = normalizeEntry(rawEntries[i])
      const sampled = entry.source.sample(delta)
      sampledBuffer.push({ entry, frame: sampled })
      if (sampled !== null) anyActive = true
    }

    if (!anyActive) {
      return null
    }

    for (const role of TRACKER_ROLES) {
      let resolved: TrackerPose | undefined
      for (let i = 0; i < sampledBuffer.length; i++) {
        const { entry, frame } = sampledBuffer[i]
        if (!frame) continue
        if (entry.roles && !entry.roles.includes(role)) continue
        const pose = frame.trackers[role]
        if (!pose) continue
        resolved = copyPoseIntoSlot(slots[role], pose)
        break
      }
      if (resolved) {
        trackers[role] = resolved
      } else {
        delete trackers[role]
      }
    }

    let hasAnyFingers = false
    for (const side of ['left', 'right'] as const) {
      let adopted = false
      for (let i = 0; i < sampledBuffer.length; i++) {
        const { entry, frame } = sampledBuffer[i]
        if (!frame || !entry.includeFingers) continue
        const srcCurls = frame.fingers?.fingers[side]
        if (!srcCurls) continue

        const dstCurls = curlsBuffer[side]
        for (const finger of FINGER_NAMES) {
          dstCurls[finger] = srcCurls[finger]
        }
        fingerData.fingers[side] = dstCurls

        const srcSpread = frame.fingers?.spread?.[side]
        if (srcSpread && fingerData.spread) {
          const dstSpread = spreadBuffer[side]
          for (const finger of SPREAD_FINGERS) {
            dstSpread[finger] = srcSpread[finger]
          }
          fingerData.spread[side] = dstSpread
        } else if (fingerData.spread) {
          delete fingerData.spread[side]
        }
        adopted = true
        hasAnyFingers = true
        break
      }

      if (!adopted) {
        delete fingerData.fingers[side]
        if (fingerData.spread) delete fingerData.spread[side]
      }
    }

    frameResult.fingers = hasAnyFingers ? fingerData : undefined
    return frameResult
  }

  return { id, sample }
}
