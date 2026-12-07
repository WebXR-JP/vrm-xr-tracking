import type { VRM } from '@pixiv/three-vrm'
import { Quaternion, Vector3 } from 'three'
import type { TrackerPose, TrackerRole, TrackingSpaceTransform } from './types.js'
import { applyWorldRotationToBone, solveTwoBoneIK, VRM_FACING_OFFSET } from './vrIK.js'

const _worldPos = new Vector3()
const _elbowWorldPos = new Vector3()
const _handWorldQuat = new Quaternion()

/**
 * トラッキング空間（XROrigin ローカル）の位置をワールド座標に変換する。
 * `space` に指定されている `scale`・`rotation`・`position` を順に適用する。
 *
 * @param localPos - トラッキング空間ローカルの位置（m）。
 * @param space - トラッキング空間のワールド変換。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns ワールド座標の位置（m）。
 */
export function xrLocalToWorldPosition(
  localPos: Vector3,
  space?: TrackingSpaceTransform,
  out: Vector3 = new Vector3(),
): Vector3 {
  out.copy(localPos)
  if (!space) return out
  if (space.scale !== undefined) out.multiplyScalar(space.scale)
  if (space.rotation) out.applyQuaternion(space.rotation)
  if (space.position) out.add(space.position)
  return out
}

/**
 * トラッキング空間（XROrigin ローカル）の回転をワールド回転に変換する。
 *
 * @param localRot - トラッキング空間ローカルの正規化済み回転。
 * @param space - トラッキング空間のワールド回転を含む変換。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns ワールド空間での正規化済み回転。
 */
export function xrLocalToWorldRotation(
  localRot: Quaternion,
  space?: Pick<TrackingSpaceTransform, 'rotation'>,
  out: Quaternion = new Quaternion(),
): Quaternion {
  out.copy(localRot)
  if (space?.rotation) out.premultiply(space.rotation)
  return out
}

/**
 * 正規化済みトラッカー姿勢（`leftHand` / `rightHand`）を用いて VRM の腕 IK を適用する。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param trackers - 部位ごとの正規化済みトラッカー姿勢マップ。
 * @param sceneWorldQuat - `vrm.scene` のワールド回転。
 * @param space - トラッキング空間のワールド変換。
 * @remarks
 * 手の位置が `null`（回転のみの 3DoF 等）や未検出の場合は、その側の腕 IK をスキップする。
 */
export function applyArmIK(
  vrm: VRM,
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  sceneWorldQuat: Quaternion,
  space?: TrackingSpaceTransform,
): void {
  const solveArm = (
    pose: TrackerPose | undefined,
    elbowPose: TrackerPose | undefined,
    isLeft: boolean,
  ): void => {
    if (!pose?.position) return
    const humanoid = vrm.humanoid
    const upperArm = humanoid?.getNormalizedBoneNode(isLeft ? 'leftUpperArm' : 'rightUpperArm')
    const lowerArm = humanoid?.getNormalizedBoneNode(isLeft ? 'leftLowerArm' : 'rightLowerArm')
    const hand = humanoid?.getNormalizedBoneNode(isLeft ? 'leftHand' : 'rightHand')
    if (!upperArm || !lowerArm || !hand) return

    xrLocalToWorldPosition(pose.position, space, _worldPos)
    const elbowWorldPos = elbowPose?.position
      ? xrLocalToWorldPosition(elbowPose.position, space, _elbowWorldPos)
      : null
    solveTwoBoneIK(upperArm, lowerArm, hand, _worldPos, isLeft, sceneWorldQuat, elbowWorldPos)
  }

  solveArm(trackers.leftHand, trackers.leftElbow, true)
  solveArm(trackers.rightHand, trackers.rightElbow, false)
}

/**
 * 正規化済みトラッカー姿勢（`leftHand` / `rightHand`）を用いて VRM の手首回転を適用する。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param trackers - 部位ごとの正規化済みトラッカー姿勢マップ。
 * @param xrOriginWorldQuat - トラッキング空間のワールド回転。省略時はローカル回転のまま適用する。
 * @remarks
 * 手の回転が `null`（位置のみの 3DoF 等）や未検出の場合は、その側の手首回転をスキップする。
 */
export function applyHandRotation(
  vrm: VRM,
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  xrOriginWorldQuat?: Quaternion,
): void {
  const applySide = (pose: TrackerPose | undefined, boneName: 'leftHand' | 'rightHand'): void => {
    if (!pose?.rotation) return
    const hand = vrm.humanoid?.getNormalizedBoneNode(boneName)
    if (!hand) return

    _handWorldQuat.copy(pose.rotation)
    if (xrOriginWorldQuat) _handWorldQuat.premultiply(xrOriginWorldQuat)
    _handWorldQuat.multiply(VRM_FACING_OFFSET)
    applyWorldRotationToBone(hand, _handWorldQuat)
    hand.updateMatrixWorld(true)
  }

  applySide(trackers.leftHand, 'leftHand')
  applySide(trackers.rightHand, 'rightHand')
}
