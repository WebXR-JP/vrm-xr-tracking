import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'
import { Quaternion, Vector3 } from 'three'
import { getAvatarRestBonePosition, getAvatarRestEyePosition } from './tracking.js'
import {
  type FingerCurlData,
  type Pose6DoF,
  type PositionOnlyPose,
  type RotationOnlyPose,
  TRACKER_ROLES,
  type TrackerPose,
  type TrackerRole,
  type TrackingFrame,
  type TrackingInputSource,
} from './types.js'

/** キャリブレーションを開始するために必要な最小トラッカー数（6 点以上） */
export const MIN_CALIBRATION_TRACKER_COUNT = 6

/**
 * 既定でキャリブレーション対象にする身体部位ロール。
 * WebXR の 3 点（`head`, `leftHand`, `rightHand`）はフロア基準・空間スケールで扱うため既定から除外する。
 */
export const DEFAULT_CALIBRATION_ROLES: readonly TrackerRole[] = [
  'hips',
  'chest',
  'leftElbow',
  'rightElbow',
  'leftKnee',
  'rightKnee',
  'leftFoot',
  'rightFoot',
]

/** トラッカー部位ロールと VRM 1.0 正規化ボーン名の対応表 */
export const TRACKER_ROLE_TO_VRM_BONE: Readonly<Record<TrackerRole, VRMHumanBoneName>> = {
  head: 'head',
  leftHand: 'leftHand',
  rightHand: 'rightHand',
  hips: 'hips',
  chest: 'chest',
  leftElbow: 'leftLowerArm',
  rightElbow: 'rightLowerArm',
  leftKnee: 'leftLowerLeg',
  rightKnee: 'rightLowerLeg',
  leftFoot: 'leftFoot',
  rightFoot: 'rightFoot',
}

/** 1 部位分のトラッカー装着オフセット（トラッカー測定値から正規化ボーン姿勢への剛体変換） */
export interface TrackerBoneOffset {
  /**
   * 位置オフセット（m）。
   * 6DoF トラッカーではトラッカーローカル座標系、位置のみ（3DoF）ではトラッキング空間座標系。
   * 回転のみのトラッカーでは `null`。
   */
  readonly positionOffset: Vector3 | null
  /**
   * 回転オフセット（右掛けで正規化ボーン回転へ変換する）。
   * 位置のみのトラッカーでは `null`。
   */
  readonly rotationOffset: Quaternion | null
}

/** 6 点以上トラッキング時のキャリブレーション結果 */
export interface TrackerCalibrationData {
  /** キャリブレーション済み部位ごとの装着オフセット */
  readonly offsets: Partial<Record<TrackerRole, TrackerBoneOffset>>
  /** キャリブレーション時の基準水平向き yaw（rad、トラッキング空間 `-Z` 正面が `0`） */
  readonly referenceYaw: number
  /** キャリブレーション時の空間スケール倍率 */
  readonly spatialScale: number
  /** キャリブレーション実行時に検出していたアクティブトラッカー数 */
  readonly trackerCount: number
  /** キャリブレーション実行時刻（UNIX ミリ秒） */
  readonly calibratedAt: number
}

/** キャリブレーション状態 */
export type TrackerCalibrationStatus = 'uncalibrated' | 'calibrated'

/** {@link canCalibrateTrackers} の設定 */
export interface CanCalibrateTrackersOptions {
  /**
   * キャリブレーションを許可する最小トラッカー数。
   *
   * @defaultValue `MIN_CALIBRATION_TRACKER_COUNT` (`6`)
   */
  readonly minTrackers?: number
  /**
   * キャリブレーション対象に含める部位ロール。
   *
   * @defaultValue `DEFAULT_CALIBRATION_ROLES`
   */
  readonly roles?: readonly TrackerRole[]
}

/** {@link calibrateTrackers} の設定 */
export interface CalibrateTrackersOptions extends CanCalibrateTrackersOptions {
  /**
   * トラッキング空間のスケール倍率（`avatarHeight / userHeight`）。
   *
   * @defaultValue `1`
   */
  readonly spatialScale?: number
  /**
   * 基準となる水平正面の yaw（rad）。省略時は `trackers.head.rotation` から自動抽出する。
   */
  readonly referenceYaw?: number
}

/** キャリブレーション状態を保持し、計算・クリア・変更購読を提供するストア */
export interface TrackerCalibrationStore {
  /** 現在のキャリブレーションデータを取得する。未キャリブレーション時は `null`。 */
  getCalibration(): TrackerCalibrationData | null
  /** 現在のキャリブレーション状態を取得する。 */
  getStatus(): TrackerCalibrationStatus
  /**
   * 現在の VRM とトラッカー姿勢からキャリブレーションを実行し、成功したら結果を保存する。
   *
   * @returns 生成されたキャリブレーションデータ。条件未達等で失敗した場合は `null`（既存状態は維持）。
   */
  calibrate(
    vrm: VRM,
    trackers: Partial<Record<TrackerRole, TrackerPose>>,
    options?: CalibrateTrackersOptions,
  ): TrackerCalibrationData | null
  /** キャリブレーションデータを直接設定する。`null` を渡すとクリアと同等になる。 */
  setCalibration(calibration: TrackerCalibrationData | null): void
  /** キャリブレーションデータを破棄し未キャリブレーション状態へ戻す。 */
  clear(): void
  /**
   * キャリブレーション状態の変更を購読する（`useSyncExternalStore` 互換）。
   *
   * @param listener - 状態変更時に呼ばれるコールバック。
   * @returns 購読解除関数。
   */
  subscribe(listener: () => void): () => void
}

/** {@link createCalibratedTrackingSource} の設定 */
export interface CalibratedTrackingSourceOptions {
  /**
   * ラップしたソースの識別名。
   *
   * @defaultValue `'calibrated'`
   */
  readonly id?: string
}

/** キャリブレーション補正を適用しつつ直近の生フレームも参照できる {@link TrackingInputSource} */
export interface CalibratedTrackingSource extends TrackingInputSource {
  /**
   * 直近の `sample()` でラップ元ソースから取得したキャリブレーション適用前の生フレームを返す。
   * 既にキャリブレーション済みの状態から再キャリブレーションを行う際に二重補正を防ぐために使用する。
   */
  getRawFrame(): TrackingFrame | null
}

const Y_AXIS = new Vector3(0, 1, 0)
const _fwd = new Vector3()
const _up = new Vector3()
const _restEyeVrm = new Vector3()
const _restBoneVrm = new Vector3()
const _expectedPos = new Vector3()
const _bodyHeadingQuat = new Quaternion()
const _headingQuat = new Quaternion()
const _invRawRot = new Quaternion()
const _offsetVec = new Vector3()

const HEADING_MIN_HORIZONTAL = 1e-4

function resolveMinTrackers(minTrackers: number | undefined): number {
  if (typeof minTrackers === 'number' && Number.isFinite(minTrackers) && minTrackers >= 1) {
    return minTrackers
  }
  return MIN_CALIBRATION_TRACKER_COUNT
}

function resolveSpatialScale(spatialScale: number | undefined): number {
  if (typeof spatialScale === 'number' && Number.isFinite(spatialScale) && spatialScale > 0) {
    return spatialScale
  }
  return 1
}

function getTargetBoneRestPosition(vrm: VRM, role: TrackerRole, out: Vector3): Vector3 | null {
  if (role === 'chest') {
    return (
      getAvatarRestBonePosition(vrm, 'chest', out) ??
      getAvatarRestBonePosition(vrm, 'upperChest', out) ??
      getAvatarRestBonePosition(vrm, 'spine', out)
    )
  }
  return getAvatarRestBonePosition(vrm, TRACKER_ROLE_TO_VRM_BONE[role], out)
}

/**
 * 現在のトラッカーマップに含まれるアクティブな部位数を数える。
 *
 * @param trackers - 部位ごとのトラッカー姿勢マップ。
 * @returns 検出されている部位数。
 */
export function countActiveTrackers(trackers: Partial<Record<TrackerRole, TrackerPose>>): number {
  let count = 0
  for (const role of TRACKER_ROLES) {
    if (trackers[role]) count++
  }
  return count
}

/**
 * キャリブレーションを実行できるトラッカー構成かどうかを判定する。
 *
 * @param trackers - 部位ごとのトラッカー姿勢マップ。
 * @param options - 最小トラッカー数や対象ロールの条件。
 * @returns アクティブ数が最小数以上かつキャリブレーション対象ロールが 1 つ以上存在すれば `true`。
 */
export function canCalibrateTrackers(
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  options?: CanCalibrateTrackersOptions,
): boolean {
  const minTrackers = resolveMinTrackers(options?.minTrackers)
  if (countActiveTrackers(trackers) < minTrackers) return false

  const roles = options?.roles ?? DEFAULT_CALIBRATION_ROLES
  for (const role of roles) {
    if (trackers[role]) return true
  }
  return false
}

/**
 * 頭部（またはトラッカー）の回転から水平正面の yaw（rad、`-Z` 正面が `0`）を抽出する。
 * 真下・真上を向いて前方向ベクトルの水平成分が退化している場合は頭上ベクトルから算出する。
 *
 * @param rotation - 対象の回転クォータニオン。
 * @returns 水平正面の yaw（rad）。
 */
export function extractHeadingYaw(rotation: Quaternion): number {
  _fwd.set(0, 0, -1).applyQuaternion(rotation)
  if (Math.hypot(_fwd.x, _fwd.z) >= HEADING_MIN_HORIZONTAL) {
    return Math.atan2(-_fwd.x, -_fwd.z)
  }

  _up.set(0, 1, 0).applyQuaternion(rotation)
  const sign = _fwd.y < 0 ? 1 : -1
  const upX = sign * _up.x
  const upZ = sign * _up.z
  if (Math.hypot(upX, upZ) >= HEADING_MIN_HORIZONTAL) {
    return Math.atan2(-upX, -upZ)
  }
  return 0
}

/**
 * キャリブレーション時の立ち位置。トラッキング空間で、アバターの基本姿勢をどこにどの向きで重ねるかを表す。
 */
export interface CalibrationBodyFrame {
  /** 水平正面の yaw（rad、トラッキング空間 `-Z` 正面が `0`） */
  readonly referenceYaw: number
  /** トラッキング空間のスケール倍率（`avatarHeight / userHeight`） */
  readonly spatialScale: number
  /** アバターの足元原点のトラッキング空間位置（m、`y = 0`） */
  readonly groundOrigin: Vector3
}

/**
 * 頭の姿勢から、直立 T ポーズで立っているユーザーの立ち位置を求める。
 *
 * @param vrm - 対象の VRM 1.0 モデル。目の高さと前後位置を頭の位置に合わせるのに使う。
 * @param head - 頭の姿勢。位置が無ければ原点に、回転が無ければ `-Z` 正面に立っているとみなす。
 * @param options - 空間スケールと明示 yaw。明示 yaw は頭の回転より優先する。
 * @returns 新しく生成した立ち位置。
 */
export function resolveCalibrationBodyFrame(
  vrm: VRM,
  head: TrackerPose | undefined,
  options?: Pick<CalibrateTrackersOptions, 'spatialScale' | 'referenceYaw'>,
): CalibrationBodyFrame {
  const spatialScale = resolveSpatialScale(options?.spatialScale)
  const referenceYaw =
    typeof options?.referenceYaw === 'number' && Number.isFinite(options.referenceYaw)
      ? options.referenceYaw
      : head?.rotation
        ? extractHeadingYaw(head.rotation)
        : 0
  _headingQuat.setFromAxisAngle(Y_AXIS, referenceYaw)

  const groundOrigin = new Vector3()
  const headPos = head?.position
  if (headPos) {
    const restEyeVrm = getAvatarRestEyePosition(vrm, _restEyeVrm)
    if (restEyeVrm) {
      // VRM (+Z 前, +X 左) -> トラッキング空間 (-Z 前, -X 左) へ変換し空間スケールで割る
      _expectedPos
        .set(
          -restEyeVrm.x / spatialScale,
          restEyeVrm.y / spatialScale,
          -restEyeVrm.z / spatialScale,
        )
        .applyQuaternion(_headingQuat)
      groundOrigin.set(headPos.x - _expectedPos.x, 0, headPos.z - _expectedPos.z)
    } else {
      groundOrigin.set(headPos.x, 0, headPos.z)
    }
  }
  return { referenceYaw, spatialScale, groundOrigin }
}

/**
 * 立ち位置に重ねたアバターの基本姿勢（T ポーズ）で、部位に対応するボーンがあるはずの位置を求める。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param role - 部位。
 * @param body - {@link resolveCalibrationBodyFrame} で求めた立ち位置。
 * @param out - 結果を書き込む先。
 * @returns トラッキング空間の位置（m）を書き込んだ `out`。部位に対応するボーンが無いときは `null`。
 */
export function getExpectedTrackerPosition(
  vrm: VRM,
  role: TrackerRole,
  body: CalibrationBodyFrame,
  out: Vector3,
): Vector3 | null {
  const restBoneVrm = getTargetBoneRestPosition(vrm, role, _restBoneVrm)
  if (!restBoneVrm) return null
  _bodyHeadingQuat.setFromAxisAngle(Y_AXIS, body.referenceYaw)
  return out
    .set(
      -restBoneVrm.x / body.spatialScale,
      restBoneVrm.y / body.spatialScale,
      -restBoneVrm.z / body.spatialScale,
    )
    .applyQuaternion(_bodyHeadingQuat)
    .add(body.groundOrigin)
}

/**
 * 6 点以上のトラッキング状態で直立 T ポーズを取ったときの身体トラッカーの装着オフセットを計算する。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param trackers - 現フレームの正規化前トラッカー姿勢マップ（`head`, `leftHand`, `rightHand` 等を含む）。
 * @param options - 空間スケール、最小トラッカー数、対象ロール、明示 yaw 等の設定。
 * @returns 算出されたキャリブレーションデータ。トラッカー数が不足している場合や対象部位の計算ができない場合は `null`。
 * @remarks
 * VRM 1.0 の基本姿勢（`vrm.scene` ローカルで前 `+Z`）をトラッキング空間（前 `-Z`）へ
 * `VRM_FACING_OFFSET`（Y 軸 π 回転）および `1 / spatialScale` で写像し、さらに `referenceYaw` と
 * 頭部位置から定まる立ち位置原点に合わせて各部位の期待ボーン姿勢を算出する。
 */
export function calibrateTrackers(
  vrm: VRM,
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  options?: CalibrateTrackersOptions,
): TrackerCalibrationData | null {
  if (!canCalibrateTrackers(trackers, options)) return null

  const roles = options?.roles ?? DEFAULT_CALIBRATION_ROLES
  const body = resolveCalibrationBodyFrame(vrm, trackers.head, options)
  const { referenceYaw, spatialScale } = body
  _headingQuat.setFromAxisAngle(Y_AXIS, referenceYaw)

  const offsets: Partial<Record<TrackerRole, TrackerBoneOffset>> = {}
  let calibratedCount = 0

  for (const role of roles) {
    const pose = trackers[role]
    if (!pose) continue

    let positionOffset: Vector3 | null = null
    let rotationOffset: Quaternion | null = null

    if (pose.position) {
      if (!getExpectedTrackerPosition(vrm, role, body, _expectedPos)) continue

      if (pose.rotation) {
        _invRawRot.copy(pose.rotation).normalize().invert()
        rotationOffset = _invRawRot.clone().multiply(_headingQuat).normalize()
        positionOffset = _expectedPos.clone().sub(pose.position).applyQuaternion(_invRawRot)
      } else {
        positionOffset = _expectedPos.clone().sub(pose.position)
      }
    } else if (pose.rotation) {
      _invRawRot.copy(pose.rotation).normalize().invert()
      rotationOffset = _invRawRot.clone().multiply(_headingQuat).normalize()
    }

    offsets[role] = { positionOffset, rotationOffset }
    calibratedCount++
  }

  if (calibratedCount === 0) return null

  return {
    offsets,
    referenceYaw,
    spatialScale,
    trackerCount: countActiveTrackers(trackers),
    calibratedAt: Date.now(),
  }
}

function applyCalibrated6DoF(
  pose: Pose6DoF,
  offset: TrackerBoneOffset,
  outPos: Vector3,
  outRot: Quaternion,
): void {
  // in-place 更新（outRot === pose.rotation）でも位置計算が壊れないよう、先に pose.rotation を参照する
  if (offset.positionOffset) {
    _offsetVec.copy(offset.positionOffset).applyQuaternion(pose.rotation)
    outPos.copy(pose.position).add(_offsetVec)
  } else {
    outPos.copy(pose.position)
  }
  if (offset.rotationOffset) {
    outRot.copy(pose.rotation).multiply(offset.rotationOffset)
  } else {
    outRot.copy(pose.rotation)
  }
}

function applyCalibratedRotationOnly(
  pose: RotationOnlyPose,
  offset: TrackerBoneOffset,
  outRot: Quaternion,
): void {
  if (offset.rotationOffset) {
    outRot.copy(pose.rotation).multiply(offset.rotationOffset)
  } else {
    outRot.copy(pose.rotation)
  }
}

function applyCalibratedPositionOnly(
  pose: PositionOnlyPose,
  offset: TrackerBoneOffset,
  outPos: Vector3,
): void {
  if (offset.positionOffset) {
    outPos.copy(pose.position).add(offset.positionOffset)
  } else {
    outPos.copy(pose.position)
  }
}

/**
 * 1 部位のトラッカー姿勢にキャリブレーションオフセットを適用する。
 *
 * @param pose - 元のトラッカー姿勢。
 * @param offset - 適用する部位オフセット。
 * @param outPosition - 位置を書き込む先（省略時は新規生成）。
 * @param outRotation - 回転を書き込む先（省略時は新規生成）。
 * @returns キャリブレーション適用後のトラッカー姿勢。
 */
export function applyTrackerPoseCalibration(
  pose: TrackerPose,
  offset: TrackerBoneOffset,
  outPosition?: Vector3,
  outRotation?: Quaternion,
): TrackerPose {
  if (pose.position && pose.rotation) {
    const pos = outPosition ?? new Vector3()
    const rot = outRotation ?? new Quaternion()
    applyCalibrated6DoF(pose, offset, pos, rot)
    return { position: pos, rotation: rot }
  }
  if (pose.rotation) {
    const rot = outRotation ?? new Quaternion()
    applyCalibratedRotationOnly(pose, offset, rot)
    return { position: null, rotation: rot }
  }
  const pos = outPosition ?? new Vector3()
  applyCalibratedPositionOnly(pose, offset, pos)
  return { position: pos, rotation: null }
}

/**
 * トラッカー姿勢マップ全体へキャリブレーションを適用する。
 *
 * @param trackers - 元のトラッカー姿勢マップ。
 * @param calibration - キャリブレーションデータ。`null` または `undefined` の場合は入力をそのまま返す。
 * @returns 補正後の新しいトラッカー姿勢マップ。オフセットを持たない部位は元の姿勢がそのまま引き継がれる。
 */
export function applyTrackerCalibration(
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  calibration: TrackerCalibrationData | null | undefined,
): Partial<Record<TrackerRole, TrackerPose>> {
  if (!calibration) return trackers

  const result: Partial<Record<TrackerRole, TrackerPose>> = {}
  for (const role of TRACKER_ROLES) {
    const pose = trackers[role]
    if (!pose) continue
    const offset = calibration.offsets[role]
    result[role] = offset ? applyTrackerPoseCalibration(pose, offset) : pose
  }
  return result
}

/**
 * トラッカーキャリブレーション状態を管理する {@link TrackerCalibrationStore} を生成する。
 *
 * @returns 新しいキャリブレーションストア。
 */
export function createTrackerCalibrationStore(): TrackerCalibrationStore {
  let currentCalibration: TrackerCalibrationData | null = null
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }

  const getCalibration = (): TrackerCalibrationData | null => currentCalibration

  const getStatus = (): TrackerCalibrationStatus =>
    currentCalibration ? 'calibrated' : 'uncalibrated'

  const setCalibration = (calibration: TrackerCalibrationData | null): void => {
    if (calibration === currentCalibration) return
    currentCalibration = calibration
    notify()
  }

  const calibrate: TrackerCalibrationStore['calibrate'] = (vrm, trackers, options) => {
    const next = calibrateTrackers(vrm, trackers, options)
    if (!next) return null
    currentCalibration = next
    notify()
    return next
  }

  const clear = (): void => {
    if (currentCalibration === null) return
    currentCalibration = null
    notify()
  }

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    getCalibration,
    getStatus,
    calibrate,
    setCalibration,
    clear,
    subscribe,
  }
}

/** パッケージ既定の共有トラッカーキャリブレーションストア */
export const defaultTrackerCalibrationStore: TrackerCalibrationStore =
  createTrackerCalibrationStore()

interface CalibratedSlot {
  readonly position: Vector3
  readonly rotation: Quaternion
  readonly pose6: Pose6DoF
  readonly rotOnly: RotationOnlyPose
  readonly posOnly: PositionOnlyPose
}

function createCalibratedSlot(): CalibratedSlot {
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

function writeSlot(
  slot: CalibratedSlot,
  pose: TrackerPose,
  offset: TrackerBoneOffset | undefined,
): TrackerPose {
  if (pose.position && pose.rotation) {
    if (offset) {
      applyCalibrated6DoF(pose, offset, slot.position, slot.rotation)
    } else {
      slot.position.copy(pose.position)
      slot.rotation.copy(pose.rotation)
    }
    return slot.pose6
  }
  if (pose.rotation) {
    if (offset) {
      applyCalibratedRotationOnly(pose, offset, slot.rotation)
    } else {
      slot.rotation.copy(pose.rotation)
    }
    return slot.rotOnly
  }
  if (offset) {
    applyCalibratedPositionOnly(pose, offset, slot.position)
  } else {
    slot.position.copy(pose.position)
  }
  return slot.posOnly
}

function isCalibrationStore(
  calibration: TrackerCalibrationStore | (() => TrackerCalibrationData | null),
): calibration is TrackerCalibrationStore {
  return typeof calibration !== 'function'
}

/**
 * 任意の {@link TrackingInputSource} をラップし、キャリブレーションオフセットを適用した
 * {@link TrackingFrame} を出力する {@link CalibratedTrackingSource} を生成する。
 *
 * @param source - 元のトラッキング入力ソース（合成済みソースも可）。
 * @param calibration - 参照する {@link TrackerCalibrationStore} またはキャリブレーションデータ取得関数。
 * @param options - ラッパーの識別名などの設定。
 * @returns ゼロアロケーションのバッファを持つキャリブレーション適用済みソース。
 */
export function createCalibratedTrackingSource(
  source: TrackingInputSource,
  calibration: TrackerCalibrationStore | (() => TrackerCalibrationData | null),
  options?: CalibratedTrackingSourceOptions,
): CalibratedTrackingSource {
  const id = options?.id ?? 'calibrated'
  // ADR: 直後の TRACKER_ROLES ループで全ロール分のスロットを初期化する。
  const slots = {} as Record<TrackerRole, CalibratedSlot>
  for (const role of TRACKER_ROLES) {
    slots[role] = createCalibratedSlot()
  }

  const trackers: Partial<Record<TrackerRole, TrackerPose>> = {}
  const frameResult: {
    trackers: Partial<Record<TrackerRole, TrackerPose>>
    fingers?: FingerCurlData
  } = { trackers }

  let lastRawFrame: TrackingFrame | null = null

  const readCalibration = (): TrackerCalibrationData | null =>
    isCalibrationStore(calibration) ? calibration.getCalibration() : calibration()

  const sample: TrackingInputSource['sample'] = (delta) => {
    const rawFrame = source.sample(delta)
    lastRawFrame = rawFrame
    if (!rawFrame) return null

    const calibrationData = readCalibration()
    if (!calibrationData) return rawFrame

    for (const role of TRACKER_ROLES) {
      const pose = rawFrame.trackers[role]
      if (!pose) {
        delete trackers[role]
        continue
      }
      trackers[role] = writeSlot(slots[role], pose, calibrationData.offsets[role])
    }
    frameResult.fingers = rawFrame.fingers
    return frameResult
  }

  const getRawFrame = (): TrackingFrame | null => lastRawFrame

  return {
    id,
    sample,
    getRawFrame,
    dispose: source.dispose ? () => source.dispose?.() : undefined,
  }
}
