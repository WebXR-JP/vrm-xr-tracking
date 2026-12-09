import { Matrix4, Quaternion, Vector3 } from 'three'
import type {
  Pose6DoF,
  PositionOnlyPose,
  RotationOnlyPose,
  TrackerPose,
  TrackerRole,
  TrackingFrame,
  TrackingInputSource,
} from './types.js'
import type { XRManagerLike } from './webxrSource.js'

/** WebXR Body Tracking モジュールを要求するためのフィーチャー名 */
export const WEBXR_BODY_TRACKING_FEATURE = 'body-tracking' as const

/**
 * 単発フレームのトラッキング欠損で脚リセットがちらつくのを防ぎつつ、
 * トラッキング喪失時は 3 点モードへ戻すまでの既定タイムアウト時間（秒）。
 */
export const DEFAULT_BODY_STALE_TIMEOUT_SECONDS = 0.5

/** WebXR Body Tracking が供給する身体部位ロール（HMD・左右の手は {@link createWebXRTrackingSource} が担当） */
export type WebXRBodyTrackerRole = Exclude<TrackerRole, 'head' | 'leftHand' | 'rightHand'>

/** 既定で有効化する身体部位ロール一覧（8 部位） */
export const DEFAULT_BODY_TRACKING_ROLES: readonly WebXRBodyTrackerRole[] = [
  'hips',
  'chest',
  'leftElbow',
  'rightElbow',
  'leftKnee',
  'rightKnee',
  'leftFoot',
  'rightFoot',
]

/**
 * WebXR Body Tracking 仕様（`XRBodyJoint`）のうち本モジュールが姿勢計算に参照するジョイント名。
 *
 * @see https://immersive-web.github.io/body-tracking/#enumdef-xrbodyjoint
 */
export type WebXRBodyJoint =
  | 'hips'
  | 'spine-middle'
  | 'spine-upper'
  | 'chest'
  | 'neck'
  | 'left-shoulder'
  | 'left-scapula'
  | 'left-arm-upper'
  | 'left-arm-lower'
  | 'right-shoulder'
  | 'right-scapula'
  | 'right-arm-upper'
  | 'right-arm-lower'
  | 'left-upper-leg'
  | 'left-lower-leg'
  | 'left-foot-ankle'
  | 'left-foot-ball'
  | 'right-upper-leg'
  | 'right-lower-leg'
  | 'right-foot-ankle'
  | 'right-foot-ball'

/** WebXR `XRBodySpace` と構造的に互換な最小インターフェース */
export interface XRBodySpaceLike extends XRSpace {
  readonly jointName?: string
}

/** WebXR `XRBody` と構造的に互換な最小インターフェース */
export interface XRBodyLike {
  readonly size?: number
  get(jointName: WebXRBodyJoint): XRBodySpaceLike | null | undefined
}

/** {@link createWebXRBodyTrackingSource} の設定 */
export interface WebXRBodyTrackingSourceOptions {
  /**
   * ソースの識別名。
   *
   * @defaultValue `'webxr-body'`
   */
  readonly id?: string
  /** 現在の XR マネージャーを取得する関数 */
  readonly getXR: () => XRManagerLike | null | undefined
  /**
   * 出力対象にする身体部位ロール、またはその取得関数。
   * 上半身のみを採用したい場合などに絞り込める。
   *
   * @defaultValue `DEFAULT_BODY_TRACKING_ROLES`
   */
  readonly roles?: readonly WebXRBodyTrackerRole[] | (() => readonly WebXRBodyTrackerRole[])
  /**
   * 足首（`ankle`）から母趾球（`ball`）への解剖学的な下向き傾斜を補正するピッチ角（rad）、またはその取得関数。
   * 正の値（Quest 実機等の目安 `0.35` rad ≒ 20°）で爪先を上向き（水平）へ戻す。
   * {@link createCalibratedTrackingSource} と併用する場合は `0` のままでよい。
   *
   * @defaultValue `0`
   */
  readonly footPitchOffset?: number | (() => number)
  /**
   * 部位ごとの `getPose()` 失敗時に直前姿勢を保持する最大秒数（ステール判定）。
   * `0` 以下の場合はタイムアウトしない。
   *
   * @defaultValue `DEFAULT_BODY_STALE_TIMEOUT_SECONDS` (`0.5`)
   */
  readonly staleTimeoutSeconds?: number
}

const MIN_HIPS_WIDTH_M = 0.02
const MIN_UP_SEGMENT_M = 0.03
const MIN_CHEST_WIDTH_M = 0.03
const MIN_FOOT_LENGTH_M = 0.02
const MIN_ORTHOGONAL_SQ = 1e-6

const X_AXIS = new Vector3(1, 0, 0)
const WORLD_UP = new Vector3(0, 1, 0)

const _right = new Vector3()
const _upHint = new Vector3()
const _forward = new Vector3()
const _shinUp = new Vector3()
const _xAxis = new Vector3()
const _yAxis = new Vector3()
const _zAxis = new Vector3()
const _basis = new Matrix4()
const _pitchQuat = new Quaternion()

/**
 * 横軸（左→右）と上方向ヒントから正規化座標系（前 `-Z`・上 `+Y`・右 `+X`）の回転クォータニオンを構築する。
 */
function buildCanonicalRotationFromRightAndUp(
  rightVec: Vector3,
  upVec: Vector3,
  out: Quaternion,
): Quaternion | null {
  _xAxis.copy(rightVec).normalize()
  _zAxis.crossVectors(_xAxis, upVec)
  if (_zAxis.lengthSq() < MIN_ORTHOGONAL_SQ) return null
  _zAxis.normalize()
  _yAxis.crossVectors(_zAxis, _xAxis).normalize()
  return out.setFromRotationMatrix(_basis.makeBasis(_xAxis, _yAxis, _zAxis))
}

/**
 * 腰・左右大腿・背骨ジョイントの空間位置から正規化済み腰回転（ユーザー `-Z` 前向き T ポーズで単位）を計算する。
 *
 * @param hips - `hips` ジョイント位置（m）。
 * @param leftUpperLeg - `left-upper-leg` ジョイント位置（m）。
 * @param rightUpperLeg - `right-upper-leg` ジョイント位置（m）。
 * @param spineUpPoint - `hips` より上方の脊椎ジョイント位置（`spine-middle` 等、m）。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns 正規化済み回転クォータニオン。左右股関節や脊椎が退化している場合は `null`。
 */
export function computeHipsRotationFromJoints(
  hips: Vector3,
  leftUpperLeg: Vector3,
  rightUpperLeg: Vector3,
  spineUpPoint: Vector3,
  out: Quaternion = new Quaternion(),
): Quaternion | null {
  _right.subVectors(rightUpperLeg, leftUpperLeg)
  if (_right.length() < MIN_HIPS_WIDTH_M) return null

  _upHint.subVectors(spineUpPoint, hips)
  if (_upHint.length() < MIN_UP_SEGMENT_M) return null

  return buildCanonicalRotationFromRightAndUp(_right, _upHint, out)
}

/**
 * 左右肩甲骨（または上腕/肩）・脊椎下側・首ジョイントの空間位置から正規化済み胸回転を計算する。
 *
 * @param leftLateral - 左側基準ジョイント位置（`left-scapula` 等、m）。
 * @param rightLateral - 右側基準ジョイント位置（`right-scapula` 等、m）。
 * @param spineLowerPoint - 首より下方の脊椎ジョイント位置（`spine-upper` 等、m）。
 * @param neckPoint - `neck` ジョイント位置（m）。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns 正規化済み回転クォータニオン。左右や上下の基準が退化している場合は `null`。
 */
export function computeChestRotationFromJoints(
  leftLateral: Vector3,
  rightLateral: Vector3,
  spineLowerPoint: Vector3,
  neckPoint: Vector3,
  out: Quaternion = new Quaternion(),
): Quaternion | null {
  _right.subVectors(rightLateral, leftLateral)
  if (_right.length() < MIN_CHEST_WIDTH_M) return null

  _upHint.subVectors(neckPoint, spineLowerPoint)
  if (_upHint.length() < MIN_UP_SEGMENT_M) return null

  return buildCanonicalRotationFromRightAndUp(_right, _upHint, out)
}

/**
 * 足首・母趾球・すねジョイントの空間位置から正規化済み足首回転を計算する。
 *
 * @param ankle - `*-foot-ankle` ジョイント位置（m）。
 * @param ball - `*-foot-ball` ジョイント位置（m）。
 * @param lowerLeg - `*-lower-leg` ジョイント位置（m）。省略または短すぎる場合はワールド上方向を使う。
 * @param footPitchOffset - 解剖学的下向き傾斜を水平へ戻すピッチ角（rad）。正値で爪先を上へ起こす。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns 正規化済み回転クォータニオン。足長が極端に短いまたは完全に垂直退化した場合は `null`。
 */
export function computeFootRotationFromJoints(
  ankle: Vector3,
  ball: Vector3,
  lowerLeg?: Vector3 | null,
  footPitchOffset = 0,
  out: Quaternion = new Quaternion(),
): Quaternion | null {
  _forward.subVectors(ball, ankle)
  if (_forward.length() < MIN_FOOT_LENGTH_M) return null

  _zAxis.copy(_forward).negate().normalize()

  let hasValidAxis = false
  if (lowerLeg) {
    _shinUp.subVectors(lowerLeg, ankle)
    if (_shinUp.length() >= MIN_UP_SEGMENT_M) {
      _xAxis.crossVectors(_shinUp, _zAxis)
      if (_xAxis.lengthSq() >= MIN_ORTHOGONAL_SQ) {
        hasValidAxis = true
      }
    }
  }

  if (!hasValidAxis) {
    _xAxis.crossVectors(WORLD_UP, _zAxis)
    if (_xAxis.lengthSq() < MIN_ORTHOGONAL_SQ) return null
  }

  _xAxis.normalize()
  _yAxis.crossVectors(_zAxis, _xAxis).normalize()
  out.setFromRotationMatrix(_basis.makeBasis(_xAxis, _yAxis, _zAxis))

  if (Number.isFinite(footPitchOffset) && footPitchOffset !== 0) {
    // 足ローカル +X 軸回りの正回転で、ankle → ball の下向き傾斜による -Z 垂れを水平（上向き）へ戻す
    out.multiply(_pitchQuat.setFromAxisAngle(X_AXIS, footPitchOffset))
  }
  return out
}

interface BodyRoleSlot {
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

function createRoleSlot(): BodyRoleSlot {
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

function resolveSlotPose(slot: BodyRoleSlot): TrackerPose | undefined {
  if (!slot.active) return undefined
  if (slot.hasPosition && slot.hasRotation) return slot.pose6
  if (slot.hasRotation) return slot.rotOnly
  if (slot.hasPosition) return slot.posOnly
  return undefined
}

function getXRFrameBody(frame: XRFrame): XRBodyLike | null {
  if (!('body' in frame)) return null
  // ADR: @types/webxr 0.5.24 には XRFrame.body の型定義が存在しないため、unknown 経由で実行時検証してから扱う。
  const rawBody = (frame as { readonly body?: unknown }).body
  if (typeof rawBody !== 'object' || rawBody === null) return null
  if (!('get' in rawBody) || typeof rawBody.get !== 'function') return null
  return rawBody as XRBodyLike
}

// spine-lower は Quest 等で hips との距離が約 1cm と短く方向が不安定なため、hips の上方向基準からは除外する
const HIPS_SPINE_CANDIDATES: readonly WebXRBodyJoint[] = ['spine-middle', 'spine-upper', 'chest']

const CHEST_LATERAL_CANDIDATES: readonly (readonly [WebXRBodyJoint, WebXRBodyJoint])[] = [
  ['left-scapula', 'right-scapula'],
  ['left-arm-upper', 'right-arm-upper'],
  ['left-shoulder', 'right-shoulder'],
]

const CHEST_LOWER_SPINE_CANDIDATES: readonly WebXRBodyJoint[] = [
  'spine-upper',
  'chest',
  'spine-middle',
  'hips',
]

/**
 * WebXR Body Tracking（`XRFrame.body`）から全身 8 部位の姿勢を読み取り、
 * 正規化済み {@link TrackingFrame} を供給する {@link TrackingInputSource} を生成する。
 *
 * @param options - XR マネージャー取得関数や対象ロール、足ピッチ補正等の設定。
 * @returns WebXR Body Tracking 入力ソース。XR セッション外または `frame.body` 不在時は `sample()` が `null` を返す。
 * @remarks
 * - `head` / `leftHand` / `rightHand` / `fingers` は出力しないため、{@link createWebXRTrackingSource} と
 *   {@link createCompositeTrackingSource} で合成して利用する想定である。
 * - Quest Browser 等のランタイム間でジョイントのローカル軸規約が揺れても破綻しないよう、
 *   回転（`hips` / `chest` / `leftFoot` / `rightFoot`）はジョイント位置から正規直交基底を再構成して求める。
 * - 返却される {@link TrackingFrame} と内部の姿勢オブジェクトはインスタンス固有のバッファを毎フレームインプレース更新する。
 */
export function createWebXRBodyTrackingSource(
  options: WebXRBodyTrackingSourceOptions,
): TrackingInputSource {
  const id = options.id ?? 'webxr-body'
  const staleTimeout = options.staleTimeoutSeconds ?? DEFAULT_BODY_STALE_TIMEOUT_SECONDS
  const hasTimeout = Number.isFinite(staleTimeout) && staleTimeout > 0

  // ADR: 直後の DEFAULT_BODY_TRACKING_ROLES ループで全身体ロール分のスロットを初期化する。
  const slots = {} as Record<WebXRBodyTrackerRole, BodyRoleSlot>
  for (const role of DEFAULT_BODY_TRACKING_ROLES) {
    slots[role] = createRoleSlot()
  }

  const trackers: Partial<Record<TrackerRole, TrackerPose>> = {}
  const frameResult: TrackingFrame = { trackers }

  const jointBufferCache = new Map<WebXRBodyJoint, Vector3>()
  const jointReadSucceeded = new Set<WebXRBodyJoint>()
  const jointReadAttempted = new Set<WebXRBodyJoint>()
  const activeRoleSet = new Set<WebXRBodyTrackerRole>()
  const tmpRot = new Quaternion()

  let elapsedSeconds = 0
  let hasValidFrame = false

  const clearRole = (role: WebXRBodyTrackerRole): void => {
    const slot = slots[role]
    slot.active = false
    slot.hasPosition = false
    slot.hasRotation = false
    delete trackers[role]
  }

  const clearAllState = (): void => {
    for (const role of DEFAULT_BODY_TRACKING_ROLES) {
      clearRole(role)
    }
    hasValidFrame = false
  }

  const resolveFootPitchOffset = (): number => {
    const raw =
      typeof options.footPitchOffset === 'function'
        ? options.footPitchOffset()
        : (options.footPitchOffset ?? 0)
    return Number.isFinite(raw) ? raw : 0
  }

  const resolveTargetRoles = (): readonly WebXRBodyTrackerRole[] => {
    if (!options.roles) return DEFAULT_BODY_TRACKING_ROLES
    return typeof options.roles === 'function' ? options.roles() : options.roles
  }

  const getJointPosition = (
    xrFrame: XRFrame,
    body: XRBodyLike,
    joint: WebXRBodyJoint,
    referenceSpace: XRReferenceSpace,
  ): Vector3 | null => {
    if (jointReadAttempted.has(joint)) {
      return jointReadSucceeded.has(joint) ? (jointBufferCache.get(joint) ?? null) : null
    }
    jointReadAttempted.add(joint)

    const space = body.get(joint)
    if (!space) return null

    let pose: XRPose | undefined
    try {
      pose = xrFrame.getPose(space, referenceSpace)
    } catch {
      pose = undefined
    }
    if (!pose) return null

    let buf = jointBufferCache.get(joint)
    if (!buf) {
      buf = new Vector3()
      jointBufferCache.set(joint, buf)
    }
    const pos = pose.transform.position
    buf.set(pos.x, pos.y, pos.z)
    jointReadSucceeded.add(joint)
    return buf
  }

  const commitSuccess = (
    role: WebXRBodyTrackerRole,
    pos: Vector3 | null,
    rot: Quaternion | null,
  ): void => {
    const slot = slots[role]
    if (pos) {
      slot.position.copy(pos)
      slot.hasPosition = true
    } else {
      slot.hasPosition = false
    }
    if (rot) {
      slot.rotation.copy(rot)
      slot.hasRotation = true
    } else {
      slot.hasRotation = false
    }
    slot.active = true
    slot.lastUpdatedSeconds = elapsedSeconds
  }

  const handleFailure = (role: WebXRBodyTrackerRole): void => {
    const slot = slots[role]
    if (!slot.active) return
    if (hasTimeout && elapsedSeconds - slot.lastUpdatedSeconds >= staleTimeout) {
      clearRole(role)
    }
  }

  const updateHips = (
    xrFrame: XRFrame,
    body: XRBodyLike,
    referenceSpace: XRReferenceSpace,
  ): void => {
    const hips = getJointPosition(xrFrame, body, 'hips', referenceSpace)
    if (!hips) {
      handleFailure('hips')
      return
    }

    const leftUpperLeg = getJointPosition(xrFrame, body, 'left-upper-leg', referenceSpace)
    const rightUpperLeg = getJointPosition(xrFrame, body, 'right-upper-leg', referenceSpace)
    let rot: Quaternion | null = null
    if (leftUpperLeg && rightUpperLeg) {
      for (const candidate of HIPS_SPINE_CANDIDATES) {
        const upPoint = getJointPosition(xrFrame, body, candidate, referenceSpace)
        if (!upPoint) continue
        if (hips.distanceTo(upPoint) < MIN_UP_SEGMENT_M) continue
        rot = computeHipsRotationFromJoints(hips, leftUpperLeg, rightUpperLeg, upPoint, tmpRot)
        if (rot) break
      }
    }
    commitSuccess('hips', hips, rot)
  }

  const updateChest = (
    xrFrame: XRFrame,
    body: XRBodyLike,
    referenceSpace: XRReferenceSpace,
  ): void => {
    const neck = getJointPosition(xrFrame, body, 'neck', referenceSpace)
    if (!neck) {
      handleFailure('chest')
      return
    }

    let leftLat: Vector3 | null = null
    let rightLat: Vector3 | null = null
    for (const [leftJoint, rightJoint] of CHEST_LATERAL_CANDIDATES) {
      const l = getJointPosition(xrFrame, body, leftJoint, referenceSpace)
      const r = getJointPosition(xrFrame, body, rightJoint, referenceSpace)
      if (l && r && l.distanceTo(r) >= MIN_CHEST_WIDTH_M) {
        leftLat = l
        rightLat = r
        break
      }
    }
    if (!leftLat || !rightLat) {
      handleFailure('chest')
      return
    }

    let rot: Quaternion | null = null
    for (const candidate of CHEST_LOWER_SPINE_CANDIDATES) {
      const lower = getJointPosition(xrFrame, body, candidate, referenceSpace)
      if (!lower) continue
      if (neck.distanceTo(lower) < MIN_UP_SEGMENT_M) continue
      rot = computeChestRotationFromJoints(leftLat, rightLat, lower, neck, tmpRot)
      if (rot) break
    }
    if (!rot) {
      handleFailure('chest')
      return
    }
    commitSuccess('chest', null, rot)
  }

  const updatePositionOnlyRole = (
    role: 'leftElbow' | 'rightElbow' | 'leftKnee' | 'rightKnee',
    joint: WebXRBodyJoint,
    xrFrame: XRFrame,
    body: XRBodyLike,
    referenceSpace: XRReferenceSpace,
  ): void => {
    const pos = getJointPosition(xrFrame, body, joint, referenceSpace)
    if (!pos) {
      handleFailure(role)
      return
    }
    commitSuccess(role, pos, null)
  }

  const updateFoot = (
    side: 'left' | 'right',
    xrFrame: XRFrame,
    body: XRBodyLike,
    referenceSpace: XRReferenceSpace,
    footPitchOffset: number,
  ): void => {
    const role: WebXRBodyTrackerRole = side === 'left' ? 'leftFoot' : 'rightFoot'
    const ankleJoint: WebXRBodyJoint = side === 'left' ? 'left-foot-ankle' : 'right-foot-ankle'
    const ballJoint: WebXRBodyJoint = side === 'left' ? 'left-foot-ball' : 'right-foot-ball'
    const lowerLegJoint: WebXRBodyJoint = side === 'left' ? 'left-lower-leg' : 'right-lower-leg'

    const ankle = getJointPosition(xrFrame, body, ankleJoint, referenceSpace)
    if (!ankle) {
      handleFailure(role)
      return
    }

    const ball = getJointPosition(xrFrame, body, ballJoint, referenceSpace)
    const lowerLeg = getJointPosition(xrFrame, body, lowerLegJoint, referenceSpace)
    const rot = ball
      ? computeFootRotationFromJoints(ankle, ball, lowerLeg, footPitchOffset, tmpRot)
      : null
    commitSuccess(role, ankle, rot)
  }

  const sample: TrackingInputSource['sample'] = (delta) => {
    const xr = options.getXR()
    if (!xr) {
      clearAllState()
      return null
    }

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

    const body = getXRFrameBody(xrFrame)
    if (!body) {
      clearAllState()
      return null
    }

    if (Number.isFinite(delta) && delta > 0) {
      elapsedSeconds += delta
    }

    jointReadSucceeded.clear()
    jointReadAttempted.clear()

    activeRoleSet.clear()
    for (const role of resolveTargetRoles()) {
      activeRoleSet.add(role)
    }

    const footPitchOffset = resolveFootPitchOffset()

    if (activeRoleSet.has('hips')) updateHips(xrFrame, body, referenceSpace)
    if (activeRoleSet.has('chest')) updateChest(xrFrame, body, referenceSpace)
    if (activeRoleSet.has('leftElbow')) {
      updatePositionOnlyRole('leftElbow', 'left-arm-lower', xrFrame, body, referenceSpace)
    }
    if (activeRoleSet.has('rightElbow')) {
      updatePositionOnlyRole('rightElbow', 'right-arm-lower', xrFrame, body, referenceSpace)
    }
    if (activeRoleSet.has('leftKnee')) {
      updatePositionOnlyRole('leftKnee', 'left-lower-leg', xrFrame, body, referenceSpace)
    }
    if (activeRoleSet.has('rightKnee')) {
      updatePositionOnlyRole('rightKnee', 'right-lower-leg', xrFrame, body, referenceSpace)
    }
    if (activeRoleSet.has('leftFoot')) {
      updateFoot('left', xrFrame, body, referenceSpace, footPitchOffset)
    }
    if (activeRoleSet.has('rightFoot')) {
      updateFoot('right', xrFrame, body, referenceSpace, footPitchOffset)
    }

    let activeCount = 0
    for (const role of DEFAULT_BODY_TRACKING_ROLES) {
      if (!activeRoleSet.has(role)) {
        clearRole(role)
        continue
      }
      const pose = resolveSlotPose(slots[role])
      if (pose) {
        trackers[role] = pose
        activeCount++
      } else {
        delete trackers[role]
      }
    }

    if (activeCount === 0) {
      hasValidFrame = false
      return null
    }

    hasValidFrame = true
    return frameResult
  }

  return { id, sample }
}
