/**
 * トラッカー（デバイス）を身体部位へ割り当てる層。
 *
 * デバイス単位の入力（{@link DeviceTrackingSource}）を、手動の割り当て・デバイスの部位ヒント・自動割り当ての順で部位へ当て、
 * 部位単位の {@link TrackingFrame} にする。
 *
 * @packageDocumentation
 */
import type { VRM } from '@pixiv/three-vrm'
import { Vector3 } from 'three'
import { solveMinCostAssignment } from './minCostAssignment.js'
import {
  type CalibrateTrackersOptions,
  DEFAULT_CALIBRATION_ROLES,
  getExpectedTrackerPosition,
  resolveCalibrationBodyFrame,
} from './trackerCalibration.js'
import { createTrackerSource } from './trackerSource.js'
import {
  type DeviceTrackerPose,
  type DeviceTrackingFrame,
  type DeviceTrackingSource,
  type Pose6DoF,
  type PositionOnlyPose,
  TRACKER_ROLES,
  type TrackerRole,
  type TrackingFrame,
  type TrackingInputSource,
} from './types.js'

/**
 * 割り当ての出どころ。
 *
 * - `manual`: ユーザーが手で決めた。部位ヒントや自動割り当てより優先し、自動割り当てで上書きされない
 * - `auto`: {@link autoAssignTrackers} が決めた。部位ヒントより優先度が低く、次の自動割り当てで置き換わる
 */
export type TrackerAssignmentOrigin = 'manual' | 'auto'

/** 1 台分の割り当て */
export type TrackerAssignmentEntry =
  | { readonly origin: 'manual'; readonly role: TrackerRole | null }
  | { readonly origin: 'auto'; readonly role: TrackerRole }

/**
 * デバイスのキー（{@link DeviceTrackerPose.key}）→ 割り当て。
 *
 * @remarks
 * 手動で `role: null` を持つデバイスは、部位ヒントがあっても使わない。
 * JSON にそのまま保存でき、読み戻すときは {@link parseTrackerAssignment} で検証する。
 */
export type TrackerAssignment = Readonly<Record<string, TrackerAssignmentEntry>>

/** 位置を持つトラッカー姿勢 */
export type PositionedTrackerPose = Pose6DoF | PositionOnlyPose

const TRACKER_ROLE_SET: ReadonlySet<string> = new Set(TRACKER_ROLES)

function isTrackerRole(value: unknown): value is TrackerRole {
  return typeof value === 'string' && TRACKER_ROLE_SET.has(value)
}

/**
 * 保存先（localStorage など）から読んだ値を {@link TrackerAssignment} として検証する。
 *
 * @param value - `JSON.parse` した値など、型が不明な値。
 * @returns 検証済みの割り当て。形が違う項目が 1 つでもあれば `null`。
 */
export function parseTrackerAssignment(value: unknown): TrackerAssignment | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const result: Record<string, TrackerAssignmentEntry> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'object' || entry === null) return null
    const origin = 'origin' in entry ? entry.origin : undefined
    const role = 'role' in entry ? entry.role : undefined
    if (origin === 'manual' && (role === null || isTrackerRole(role))) {
      result[key] = { origin, role }
    } else if (origin === 'auto' && isTrackerRole(role)) {
      result[key] = { origin, role }
    } else {
      return null
    }
  }
  return result
}

/**
 * 現在のトラッカー一覧に割り当てを当て、デバイスごとの部位を決める。
 *
 * @param devices - 現フレームのトラッカー一覧。
 * @param assignment - 割り当て。`null` なら部位ヒントだけで決める。
 * @param out - 結果を書き込む先。最初に空にする。
 * @returns デバイスのキー → 部位を書き込んだ `out`。部位の決まらないデバイスは含まない。
 * @remarks
 * 優先順は手動 → 部位ヒント → 自動。同じ部位を複数のデバイスが取り合うときは、優先順が高い方、同順なら `devices` で先の方が取る。
 */
export function resolveDeviceRoles(
  devices: readonly DeviceTrackerPose[],
  assignment: TrackerAssignment | null,
  out: Map<string, TrackerRole> = new Map(),
): Map<string, TrackerRole> {
  out.clear()
  // 毎フレーム呼ばれるので Set を作らず、数台分の `out` を走査して部位の重複を調べる
  const take = (key: string, role: TrackerRole): void => {
    for (const takenRole of out.values()) {
      if (takenRole === role) return
    }
    out.set(key, role)
  }

  for (const device of devices) {
    const entry = assignment?.[device.key]
    if (entry?.origin === 'manual' && entry.role !== null) take(device.key, entry.role)
  }
  for (const device of devices) {
    if (assignment?.[device.key]?.origin === 'manual') continue
    if (device.roleHint !== undefined) take(device.key, device.roleHint)
  }
  for (const device of devices) {
    if (out.has(device.key)) continue
    const entry = assignment?.[device.key]
    if (entry?.origin === 'auto') take(device.key, entry.role)
  }
  return out
}

/**
 * 自動割り当てで、部位の期待位置からトラッカーがこれ以上離れていたら割り当てない距離（m）。
 *
 * 装着位置のずれ（太もも外側・足の甲などで 10〜15 cm）と、アバターとユーザーの体型差を許す仮の値。実機で詰める。
 */
export const DEFAULT_AUTO_ASSIGN_MAX_DISTANCE = 0.3

/** {@link autoAssignTrackers} の設定 */
export interface AutoAssignTrackersOptions
  extends Pick<CalibrateTrackersOptions, 'spatialScale' | 'referenceYaw'> {
  /**
   * 自動割り当ての対象にする部位。
   *
   * @defaultValue `DEFAULT_CALIBRATION_ROLES`（頭と両手は HMD・コントローラーが担うため含めない）
   */
  readonly roles?: readonly TrackerRole[]
  /**
   * 期待位置からこの距離（m）を超えて離れたトラッカーは割り当てない。
   *
   * @defaultValue `DEFAULT_AUTO_ASSIGN_MAX_DISTANCE`
   */
  readonly maxDistance?: number
  /**
   * 現在の割り当て。手動の割り当てがあるデバイスと、それが取っている部位は自動割り当ての対象から外す。
   */
  readonly assignment?: TrackerAssignment | null
}

// ADR: ハンガリアン法は有限のコストを前提にするので、割り当てられない組は無限大ではなく十分大きな有限値にする
const UNREACHABLE_COST = 1e9

/**
 * 直立 T ポーズのユーザーのトラッカー位置から、各トラッカーの部位を推定する。
 *
 * @param vrm - 期待位置の基準にする VRM 1.0 モデル。
 * @param devices - T ポーズ中のトラッカー一覧。位置を持たないトラッカーは推定できないので対象外。
 * @param head - 頭（HMD）の姿勢。立ち位置と正面の向きを決める。
 * @param options - 空間スケール、対象部位、最大距離、現在の割り当て。
 * @returns デバイスのキー → 推定した部位。
 * @remarks
 * アバターの基本姿勢を頭に合わせて立たせたときの各部位の期待位置と、トラッカー位置との距離の二乗和が最小になる組を選ぶ。
 * 手動の割り当てがあるデバイスと部位ヒントを持つデバイスは対象外で、それらが取っている部位も候補から外す。
 */
export function autoAssignTrackers(
  vrm: VRM,
  devices: readonly DeviceTrackerPose[],
  head: PositionedTrackerPose,
  options?: AutoAssignTrackersOptions,
): Record<string, TrackerRole> {
  const assignment = options?.assignment ?? null
  const maxDistance = options?.maxDistance ?? DEFAULT_AUTO_ASSIGN_MAX_DISTANCE
  const manualOnly: Record<string, TrackerAssignmentEntry> = {}
  if (assignment) {
    for (const [key, entry] of Object.entries(assignment)) {
      if (entry.origin === 'manual') manualOnly[key] = entry
    }
  }
  const fixed = resolveDeviceRoles(devices, manualOnly)
  const takenRoles = new Set(fixed.values())

  const body = resolveCalibrationBodyFrame(vrm, head, options)
  const roles: TrackerRole[] = []
  const expected: Vector3[] = []
  for (const role of options?.roles ?? DEFAULT_CALIBRATION_ROLES) {
    if (takenRoles.has(role)) continue
    const position = getExpectedTrackerPosition(vrm, role, body, new Vector3())
    if (!position) continue
    roles.push(role)
    expected.push(position)
  }

  const candidates: { readonly key: string; readonly position: Vector3 }[] = []
  for (const device of devices) {
    const { position } = device.pose
    if (position === null || device.roleHint !== undefined || manualOnly[device.key]) continue
    candidates.push({ key: device.key, position })
  }
  const result: Record<string, TrackerRole> = {}
  if (candidates.length === 0 || roles.length === 0) return result

  // 列は部位と、トラッカーごとの「割り当てない」ダミー列。ダミーのコストを最大距離の二乗にすると、
  // それより遠い部位しか残らないトラッカーはダミーを選ぶ
  const dummyCost = maxDistance * maxDistance
  const cost = candidates.map(({ position }) => {
    const row = expected.map((target) => {
      const distanceSq = target.distanceToSquared(position)
      return distanceSq <= dummyCost ? distanceSq : UNREACHABLE_COST
    })
    for (let i = 0; i < candidates.length; i++) row.push(dummyCost)
    return row
  })

  const columns = solveMinCostAssignment(cost)
  candidates.forEach(({ key }, i) => {
    const column = columns[i]
    if (column < roles.length && cost[i][column] < UNREACHABLE_COST) {
      result[key] = roles[column]
    }
  })
  return result
}

/** 割り当てを保持し、変更を購読できるストア */
export interface TrackerAssignmentStore {
  /** 現在の割り当て。変更のたびに別のオブジェクトになる */
  getAssignment(): TrackerAssignment
  /** 割り当てを丸ごと置き換える（保存した割り当ての読み戻しなど） */
  setAssignment(assignment: TrackerAssignment): void
  /**
   * デバイスの部位を手で決める。ほかのデバイスに同じ部位が割り当たっていれば、そちらの割り当ては外す。
   *
   * @param key - デバイスのキー。
   * @param role - 部位。`null` ならそのデバイスを使わない（部位ヒントも無視する）。
   */
  assign(key: string, role: TrackerRole | null): void
  /** デバイスの割り当てを消し、部位ヒントと自動割り当てに任せる */
  unassign(key: string): void
  /**
   * {@link autoAssignTrackers} で部位を推定し、これまでの自動割り当てと置き換える。手動の割り当ては残す。
   *
   * @returns 推定した割り当て（デバイスのキー → 部位）。
   * @remarks
   * 割り当てを使う入力ソースに反映されるのは、次の `sample()` から。
   */
  autoAssign(
    vrm: VRM,
    devices: readonly DeviceTrackerPose[],
    head: PositionedTrackerPose,
    options?: Omit<AutoAssignTrackersOptions, 'assignment'>,
  ): Readonly<Record<string, TrackerRole>>
  /** すべての割り当てを消す */
  clear(): void
  /**
   * 割り当ての変更を購読する（`useSyncExternalStore` 互換）。
   *
   * @returns 購読解除関数。
   */
  subscribe(listener: () => void): () => void
}

/**
 * {@link TrackerAssignmentStore} を生成する。
 *
 * @param initial - 初期の割り当て。
 */
export function createTrackerAssignmentStore(
  initial: TrackerAssignment = {},
): TrackerAssignmentStore {
  let current = initial
  const listeners = new Set<() => void>()

  const replace = (next: TrackerAssignment): void => {
    current = next
    for (const listener of listeners) listener()
  }

  return {
    getAssignment: () => current,
    setAssignment: (assignment) => {
      if (assignment !== current) replace(assignment)
    },
    assign: (key, role) => {
      const next: Record<string, TrackerAssignmentEntry> = {}
      for (const [otherKey, entry] of Object.entries(current)) {
        if (otherKey === key) continue
        if (role !== null && entry.role === role) continue
        next[otherKey] = entry
      }
      next[key] = { origin: 'manual', role }
      replace(next)
    },
    unassign: (key) => {
      if (!(key in current)) return
      const { [key]: _removed, ...rest } = current
      replace(rest)
    },
    autoAssign: (vrm, devices, head, options) => {
      const assigned = autoAssignTrackers(vrm, devices, head, { ...options, assignment: current })
      const next: Record<string, TrackerAssignmentEntry> = {}
      for (const [key, entry] of Object.entries(current)) {
        if (entry.origin === 'manual') next[key] = entry
      }
      for (const [key, role] of Object.entries(assigned)) {
        next[key] = { origin: 'auto', role }
      }
      replace(next)
      return assigned
    },
    clear: () => {
      if (Object.keys(current).length > 0) replace({})
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** パッケージ既定の共有割り当てストア */
export const defaultTrackerAssignmentStore: TrackerAssignmentStore = createTrackerAssignmentStore()

/** {@link createAssignedTrackingSource} の設定 */
export interface AssignedTrackingSourceOptions {
  /**
   * ソースの識別名。
   *
   * @defaultValue デバイスソースの `id`
   */
  readonly id?: string
}

/** 割り当て済みの部位単位フレームと、割り当て前のトラッカー一覧の両方を読める入力ソース */
export interface AssignedTrackingSource extends TrackingInputSource {
  /**
   * 直近の `sample()` で読んだ割り当て前のトラッカー一覧。自動割り当てや割り当て UI に使う。
   * 次の `sample()` で書き換わるので、保持するときはコピーする。
   */
  getDeviceFrame(): DeviceTrackingFrame | null
}

/**
 * デバイス単位の入力ソースに割り当てを当て、部位単位の入力ソースにする。
 *
 * @param source - デバイス単位の入力ソース。
 * @param getAssignment - 毎フレーム読む割り当て。`null` なら部位ヒントだけで決める。
 * @param options - ソースの識別名。
 * @returns 割り当て済みの入力ソース。回転はトラッカー本体の向きのままなので、キャリブレーションで包んでから使う。
 */
export function createAssignedTrackingSource(
  source: DeviceTrackingSource,
  getAssignment: () => TrackerAssignment | null = () => null,
  options?: AssignedTrackingSourceOptions,
): AssignedTrackingSource {
  const id = options?.id ?? source.id
  const inner = createTrackerSource({ id })
  const roles = new Map<string, TrackerRole>()
  const seen = new Set<TrackerRole>()
  let deviceFrame: DeviceTrackingFrame | null = null

  const sample = (delta: number): TrackingFrame | null => {
    deviceFrame = source.sample(delta)
    if (!deviceFrame) {
      inner.clearAll()
      return null
    }
    resolveDeviceRoles(deviceFrame.devices, getAssignment(), roles)
    seen.clear()
    for (const device of deviceFrame.devices) {
      const role = roles.get(device.key)
      if (role === undefined) continue
      inner.setTracker(role, device.pose.position, device.pose.rotation)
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
    getDeviceFrame: () => deviceFrame,
    dispose: () => {
      inner.clearAll()
      source.dispose?.()
    },
  }
}
