import type { VRM } from '@pixiv/three-vrm'
import { type Object3D, Quaternion, Vector3 } from 'three'
import {
  applyArmIK,
  applyHandRotation,
  xrLocalToWorldPosition,
  xrLocalToWorldRotation,
} from './armIK.js'
import { type BodyYawConfig, updateBodyYaw, wrapAngle } from './bodyYaw.js'
import {
  computeHeadOffsetFromRestPose,
  getAvatarRestBonePosition,
  getAvatarRestEyePosition,
  getAvatarRestHipsPosition,
  measureLegLength,
  updateHipsFromHeadTracking,
} from './tracking.js'
import type { TrackerPose, TrackerRole, TrackingSpaceTransform } from './types.js'
import {
  applyUpperBodyRotation,
  applyWorldRotationToBone,
  type TorsoBendConfig,
  VRM_FACING_OFFSET,
} from './vrIK.js'
import { extractHeadRotationFromCamera } from './xrOrigin.js'

/** {@link applyFullBodyTracking} の設定 */
export interface FullBodyTrackingOptions {
  /** トラッキング空間（XROrigin）のワールド変換 */
  readonly space?: TrackingSpaceTransform
  /** 前フレームからの経過時間（秒） */
  readonly delta: number
  /**
   * 3 点フォールバック時に用いる基本姿勢の `hips` 位置（親ローカル座標、m）。
   * 省略時は VRM の基本姿勢から取得する。
   */
  readonly initialHipsPos?: Vector3 | null
  /**
   * 3 点フォールバック時のしゃがみ計算に用いる脚の長さ（m）。
   * 省略時は {@link measureLegLength} で計測する。
   */
  readonly legLength?: number
  /** 3 点フォールバック時の下向き背中曲げ設定 */
  readonly torsoBend?: TorsoBendConfig
  /** 腰 yaw 推定の設定（`hips` 回転欠損時や 3 点フォールバック時に使用） */
  readonly bodyYaw?: BodyYawConfig
  /** 3 点フォールバック時に急激な移動を抑制するか */
  readonly isRapidMovement?: boolean
}

const _headWorldPos = new Vector3()
const _headWorldQuat = new Quaternion()
const _headVrmWorldQuat = new Quaternion()
const _hipsWorldPos = new Vector3()
const _hipsWorldQuat = new Quaternion()
const _chestWorldQuat = new Quaternion()
const _leftHandWorld = new Vector3()
const _rightHandWorld = new Vector3()
const _relativeHeadChange = new Vector3()
const _fallbackRestHipsPos = new Vector3()
const _bodyWorldQuat = new Quaternion()

const _targetFootPos = new Vector3()
const _kneeWorldPos = new Vector3()
const _hipPos = new Vector3()
const _kneeBonePos = new Vector3()
const _footBonePos = new Vector3()
const _hipToTarget = new Vector3()
const _targetDir = new Vector3()
const _poleDir = new Vector3()
const _hipsFwd = new Vector3()
const _hipsDown = new Vector3()
const _hipsRight = new Vector3()
const _refPole = new Vector3()
const _refSwingQuat = new Quaternion()
const _fallbackPole = new Vector3()
const _footFwd = new Vector3()
const _footPole = new Vector3()
const _footWorldQuat = new Quaternion()
const _kneePerp = new Vector3()
const _kneeLat = new Vector3()
const _outwardAxis = new Vector3()
const _rotAxis = new Vector3()
const _targetUpperDir = new Vector3()
const _initialUpperDir = new Vector3()
const _swingQuat = new Quaternion()
const _upperWorldQuat = new Quaternion()
const _curFwd = new Vector3()
const _desiredFwd = new Vector3()
const _twistQuat = new Quaternion()
const _initialLowerDir = new Vector3()
const _targetLowerDir = new Vector3()
const _lowerWorldQuat = new Quaternion()

const _identityQuat = new Quaternion()
const _relQuat = new Quaternion()
const _stepQuat = new Quaternion()
const _invQuat = new Quaternion()
const _aimQuat = new Quaternion()
const _targetTorsoWorldQuat = new Quaternion()
const _finalTorsoWorldQuat = new Quaternion()
const _restHeadVrm = new Vector3()
const _restEyeVrm = new Vector3()
const _restSpineVrm = new Vector3()
const _eyeOffsetWorld = new Vector3()
const _headEyeOffsetLocal = new Vector3()
const _currentEyeWorldPos = new Vector3()
const _hipsShiftedWorldPos = new Vector3()
const _targetHeadBoneWorldPos = new Vector3()
const _torsoRootWorldPos = new Vector3()
const _desiredSpineVec = new Vector3()
const _restSpineVec = new Vector3()
const _aimAxis = new Vector3()

const FBT_ROLES: readonly TrackerRole[] = [
  'hips',
  'chest',
  'leftKnee',
  'rightKnee',
  'leftFoot',
  'rightFoot',
]

/** 背骨の頭追従傾きの最大角（rad、60°） */
const MAX_SPINE_AIM_ANGLE = Math.PI / 3

/** 足向きポールを基準ポールへ混ぜる際、最大ブレンド率（50%）に達する内積閾値（cos(60°)） */
const FOOT_POLE_FULL_BLEND_DOT = 0.5

/**
 * 膝トラッカーの直交成分が大腿長に対してこの比率未満のとき、フォールバック方向を補って
 * 直立付近や微小な後方ノイズによる横跳ね・反転を抑えるヒューリスティック比率（大腿 0.4m で 4cm 相当）
 */
const KNEE_POLE_STABILIZE_RATIO = 0.1

/** 解剖学的基準ポールからの膝の外側許容角（rad、85°。あぐら等の外旋を許容しつつ 90° 超の後方折れを防ぐ） */
const MAX_KNEE_OUTWARD_ANGLE = (85 * Math.PI) / 180

/** 解剖学的基準ポールからの膝の内側許容角（rad、75°。内股等を許容しつつ 90° 超の後方折れを防ぐ） */
const MAX_KNEE_INWARD_ANGLE = (75 * Math.PI) / 180

/** 前フレームで脚 IK を適用した VRM（足トラッカー消失時に 1 回だけ脚ボーンをリセットする） */
const _fbtLegActiveVrms = new WeakSet<VRM>()

function ensureShortestArc(q: Quaternion): Quaternion {
  if (q.w < 0) {
    q.set(-q.x, -q.y, -q.z, -q.w)
  }
  return q
}

function setQuaternionFromUnitVectorsSafe(
  from: Vector3,
  to: Vector3,
  fallbackAxis: Vector3,
  out: Quaternion,
): Quaternion {
  const dot = from.dot(to)
  if (dot < -0.999999) {
    return out.setFromAxisAngle(fallbackAxis, Math.PI)
  }
  return out.setFromUnitVectors(from, to)
}

function projectOrthogonalNormalized(v: Vector3, normal: Vector3, out: Vector3): boolean {
  out.copy(v).addScaledVector(normal, -v.dot(normal))
  if (out.lengthSq() < 1e-4) return false
  out.normalize()
  return true
}

function computeAnatomicalKneePole(
  hipsWorldQuat: Quaternion,
  targetDir: Vector3,
  out: Vector3,
): void {
  // ADR: hipsFwd の直交射影では脚が水平を超えたときや腰が 90° 以上前傾したときにポールが 180° 反転する。
  // 腰の標準下向き（-Y）を targetDir へ回す最短弧回転で腰正面（+Z）を平行移動し、全方向で連続かつ腰姿勢に追従する基準ポールを得る。
  _hipsDown.set(0, -1, 0).applyQuaternion(hipsWorldQuat)
  _hipsFwd.set(0, 0, 1).applyQuaternion(hipsWorldQuat)
  _hipsRight.set(1, 0, 0).applyQuaternion(hipsWorldQuat)
  setQuaternionFromUnitVectorsSafe(_hipsDown, targetDir, _hipsRight, _refSwingQuat)
  out.copy(_hipsFwd).applyQuaternion(_refSwingQuat).normalize()
}

function resolveKneePole(
  kneePose: TrackerPose | undefined,
  footPose: TrackerPose,
  upperLegWorldPos: Vector3,
  targetDir: Vector3,
  hipsWorldQuat: Quaternion,
  upperLen: number,
  isLeft: boolean,
  space: TrackingSpaceTransform | undefined,
  out: Vector3,
): void {
  computeAnatomicalKneePole(hipsWorldQuat, targetDir, _refPole)
  _fallbackPole.copy(_refPole)

  if (footPose.rotation) {
    xrLocalToWorldRotation(footPose.rotation, space, _footWorldQuat).multiply(VRM_FACING_OFFSET)
    _footFwd.set(0, 0, 1).applyQuaternion(_footWorldQuat)
    if (projectOrthogonalNormalized(_footFwd, targetDir, _footPole)) {
      const align = _footPole.dot(_refPole)
      // 基準ポールと反対側を向いた足向き（爪先下げ等）は逆関節の要因になるため混ぜない
      if (align > 0) {
        const weight = 0.5 * Math.min(1, align / FOOT_POLE_FULL_BLEND_DOT)
        _fallbackPole
          .multiplyScalar(1 - weight)
          .addScaledVector(_footPole, weight)
          .normalize()
      }
    }
  }

  if (!kneePose?.position) {
    out.copy(_fallbackPole)
    return
  }

  xrLocalToWorldPosition(kneePose.position, space, _kneeWorldPos)
  _kneeWorldPos.sub(upperLegWorldPos)
  _kneePerp.copy(_kneeWorldPos).addScaledVector(targetDir, -_kneeWorldPos.dot(targetDir))

  const fwd = _kneePerp.dot(_refPole)
  _kneeLat.copy(_kneePerp).addScaledVector(_refPole, -fwd)

  // 後方成分（fwd < 0）を除去しつつ、直立付近や微小後方ズレではフォールバック方向を補って極端な横跳ねを抑える
  const stabilizeDist = upperLen * KNEE_POLE_STABILIZE_RATIO
  const safeFwd = Math.max(0, fwd)
  const fallbackBias = Math.max(0, stabilizeDist - fwd)
  out
    .copy(_refPole)
    .multiplyScalar(safeFwd)
    .add(_kneeLat)
    .addScaledVector(_fallbackPole, fallbackBias)

  if (out.lengthSq() < 1e-8) {
    out.copy(_fallbackPole)
    return
  }
  out.normalize()

  if (isLeft) {
    _outwardAxis.crossVectors(_refPole, targetDir)
  } else {
    _outwardAxis.crossVectors(targetDir, _refPole)
  }
  if (_outwardAxis.lengthSq() < 1e-8) return
  _outwardAxis.normalize()

  // 解剖学的基準ポールからの左右角度をクランプし、極端な内外旋入力でも 90° を超えて後方へ折れないようにする
  const angle = Math.atan2(out.dot(_outwardAxis), out.dot(_refPole))
  const clampedAngle = Math.max(-MAX_KNEE_INWARD_ANGLE, Math.min(MAX_KNEE_OUTWARD_ANGLE, angle))
  if (clampedAngle !== angle) {
    out
      .copy(_refPole)
      .multiplyScalar(Math.cos(clampedAngle))
      .addScaledVector(_outwardAxis, Math.sin(clampedAngle))
      .normalize()
  }
}

function solveLegTwoBoneIK(
  upperLeg: Object3D,
  lowerLeg: Object3D,
  foot: Object3D,
  footPose: TrackerPose,
  kneePose: TrackerPose | undefined,
  hipsWorldQuat: Quaternion,
  isLeft: boolean,
  space: TrackingSpaceTransform | undefined,
): void {
  if (!footPose.position) return

  upperLeg.quaternion.identity()
  lowerLeg.quaternion.identity()
  upperLeg.updateMatrixWorld(true)

  _hipPos.setFromMatrixPosition(upperLeg.matrixWorld)
  _kneeBonePos.setFromMatrixPosition(lowerLeg.matrixWorld)
  _footBonePos.setFromMatrixPosition(foot.matrixWorld)

  const upperLen = _hipPos.distanceTo(_kneeBonePos)
  const lowerLen = _kneeBonePos.distanceTo(_footBonePos)
  if (upperLen < 1e-4 || lowerLen < 1e-4) return

  xrLocalToWorldPosition(footPose.position, space, _targetFootPos)
  _hipToTarget.copy(_targetFootPos).sub(_hipPos)
  const targetDistance = _hipToTarget.length()
  if (targetDistance < 1e-6) {
    _targetDir.set(0, -1, 0)
  } else {
    _targetDir.copy(_hipToTarget).divideScalar(targetDistance)
  }

  const minDist = Math.abs(upperLen - lowerLen) + 0.001
  const maxDist = upperLen + lowerLen - 0.001
  const clampedDist = Math.max(minDist, Math.min(targetDistance, maxDist))

  const cosThigh =
    (upperLen * upperLen + clampedDist * clampedDist - lowerLen * lowerLen) /
    (2 * upperLen * clampedDist)
  const thighAngle = Math.acos(Math.max(-1, Math.min(1, cosThigh)))

  resolveKneePole(
    kneePose,
    footPose,
    _hipPos,
    _targetDir,
    hipsWorldQuat,
    upperLen,
    isLeft,
    space,
    _poleDir,
  )

  _rotAxis.crossVectors(_targetDir, _poleDir)
  if (_rotAxis.lengthSq() > 1e-6) {
    _rotAxis.normalize()
  } else {
    _rotAxis.set(isLeft ? -1 : 1, 0, 0)
  }

  _targetUpperDir
    .copy(_targetDir)
    .multiplyScalar(Math.cos(thighAngle))
    .addScaledVector(_poleDir, Math.sin(thighAngle))
    .normalize()

  _initialUpperDir.copy(_kneeBonePos).sub(_hipPos)
  if (_initialUpperDir.lengthSq() < 1e-8) return
  _initialUpperDir.normalize()

  setQuaternionFromUnitVectorsSafe(_initialUpperDir, _targetUpperDir, _rotAxis, _swingQuat)

  if (upperLeg.parent) {
    upperLeg.parent.getWorldQuaternion(_upperWorldQuat)
  } else {
    _upperWorldQuat.identity()
  }
  _upperWorldQuat.premultiply(_swingQuat)

  // 脚を左右へ開いたときも太ももの正面（+Z）が膝の向きへ揃うよう長軸回りのねじれを合わせる。
  // _poleDir の直交射影では thighAngle > 90° のときに符号反転して太ももが裏返るため、
  // (_targetDir, _poleDir) 平面上で _targetUpperDir に直交する屈曲面の法線を直接求める。
  _curFwd.set(0, 0, 1).applyQuaternion(_upperWorldQuat)
  _desiredFwd
    .copy(_poleDir)
    .multiplyScalar(Math.cos(thighAngle))
    .addScaledVector(_targetDir, -Math.sin(thighAngle))
  if (
    projectOrthogonalNormalized(_curFwd, _targetUpperDir, _curFwd) &&
    _desiredFwd.lengthSq() > 1e-6
  ) {
    _desiredFwd.normalize()
    setQuaternionFromUnitVectorsSafe(_curFwd, _desiredFwd, _targetUpperDir, _twistQuat)
    _upperWorldQuat.premultiply(_twistQuat)
  }

  applyWorldRotationToBone(upperLeg, _upperWorldQuat)
  upperLeg.updateMatrixWorld(true)

  _kneeBonePos.setFromMatrixPosition(lowerLeg.matrixWorld)
  _footBonePos.setFromMatrixPosition(foot.matrixWorld)
  _initialLowerDir.copy(_footBonePos).sub(_kneeBonePos)
  _targetLowerDir.copy(_targetFootPos).sub(_kneeBonePos)
  if (_initialLowerDir.lengthSq() < 1e-8 || _targetLowerDir.lengthSq() < 1e-8) return
  _initialLowerDir.normalize()
  _targetLowerDir.normalize()

  setQuaternionFromUnitVectorsSafe(_initialLowerDir, _targetLowerDir, _rotAxis, _swingQuat)
  if (lowerLeg.parent) {
    lowerLeg.parent.getWorldQuaternion(_lowerWorldQuat)
  } else {
    _lowerWorldQuat.identity()
  }
  _lowerWorldQuat.premultiply(_swingQuat)
  applyWorldRotationToBone(lowerLeg, _lowerWorldQuat)
  lowerLeg.updateMatrixWorld(true)
}

function resetLegBones(vrm: VRM): void {
  const humanoid = vrm.humanoid
  if (!humanoid) return
  const legBones = [
    'leftUpperLeg',
    'leftLowerLeg',
    'leftFoot',
    'rightUpperLeg',
    'rightLowerLeg',
    'rightFoot',
  ] as const
  for (const name of legBones) {
    const bone = humanoid.getNormalizedBoneNode(name)
    if (bone) {
      bone.quaternion.identity()
      bone.updateMatrixWorld(true)
    }
  }
}

/**
 * 身体用トラッカー（腰・胸・膝・足）が 1 つ以上存在するかを判定する。
 *
 * @param trackers - 部位ごとのトラッカー姿勢マップ。
 * @returns フルボディ用の部位が含まれていれば `true`。
 */
export function hasFullBodyTrackers(trackers: Partial<Record<TrackerRole, TrackerPose>>): boolean {
  for (const role of FBT_ROLES) {
    if (trackers[role]) return true
  }
  return false
}

/**
 * 正規化済み足・膝トラッカー姿勢を用いて VRM の脚 Two-Bone IK を適用する。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param trackers - 部位ごとの正規化済みトラッカー姿勢マップ。
 * @param hipsWorldQuat - 基準となる腰（`hips`）のワールド回転。
 * @param space - トラッキング空間のワールド変換。
 */
export function applyLegIK(
  vrm: VRM,
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  hipsWorldQuat: Quaternion,
  space?: TrackingSpaceTransform,
): void {
  const humanoid = vrm.humanoid
  if (!humanoid) return

  const leftUpper = humanoid.getNormalizedBoneNode('leftUpperLeg')
  const leftLower = humanoid.getNormalizedBoneNode('leftLowerLeg')
  const leftFoot = humanoid.getNormalizedBoneNode('leftFoot')
  if (leftUpper && leftLower && leftFoot && trackers.leftFoot) {
    solveLegTwoBoneIK(
      leftUpper,
      leftLower,
      leftFoot,
      trackers.leftFoot,
      trackers.leftKnee,
      hipsWorldQuat,
      true,
      space,
    )
  }

  const rightUpper = humanoid.getNormalizedBoneNode('rightUpperLeg')
  const rightLower = humanoid.getNormalizedBoneNode('rightLowerLeg')
  const rightFoot = humanoid.getNormalizedBoneNode('rightFoot')
  if (rightUpper && rightLower && rightFoot && trackers.rightFoot) {
    solveLegTwoBoneIK(
      rightUpper,
      rightLower,
      rightFoot,
      trackers.rightFoot,
      trackers.rightKnee,
      hipsWorldQuat,
      false,
      space,
    )
  }
}

/**
 * 正規化済み足トラッカー姿勢を用いて VRM の足首回転を適用する。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param trackers - 部位ごとの正規化済みトラッカー姿勢マップ。
 * @param xrOriginWorldQuat - トラッキング空間のワールド回転。省略時はローカル回転のまま適用する。
 */
export function applyFootRotation(
  vrm: VRM,
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  xrOriginWorldQuat?: Quaternion,
): void {
  const applySide = (pose: TrackerPose | undefined, boneName: 'leftFoot' | 'rightFoot'): void => {
    if (!pose?.rotation) return
    const foot = vrm.humanoid?.getNormalizedBoneNode(boneName)
    if (!foot) return

    _footWorldQuat.copy(pose.rotation)
    if (xrOriginWorldQuat) _footWorldQuat.premultiply(xrOriginWorldQuat)
    _footWorldQuat.multiply(VRM_FACING_OFFSET)
    applyWorldRotationToBone(foot, _footWorldQuat)
    foot.updateMatrixWorld(true)
  }

  applySide(trackers.leftFoot, 'leftFoot')
  applySide(trackers.rightFoot, 'rightFoot')
}

function applyNeckAndHeadRotation(
  vrm: VRM,
  topTorso: Object3D,
  headVrmWorldQuat: Quaternion,
): void {
  const neck = vrm.humanoid?.getNormalizedBoneNode('neck')
  const head = vrm.humanoid?.getNormalizedBoneNode('head')
  if (!head) return

  topTorso.updateMatrixWorld(true)
  if (neck) {
    topTorso.getWorldQuaternion(_invQuat)
    _invQuat.invert()
    _relQuat.copy(_invQuat).multiply(headVrmWorldQuat)
    ensureShortestArc(_relQuat)
    neck.quaternion.copy(_identityQuat).slerp(_relQuat, 0.35)
    neck.updateMatrixWorld(true)
  }
  applyWorldRotationToBone(head, headVrmWorldQuat)
  head.updateMatrixWorld(true)
}

function applyChestTrackerUpperBody(
  vrm: VRM,
  hips: Object3D,
  hipsWorldQuat: Quaternion,
  chestWorldQuat: Quaternion,
  headVrmWorldQuat: Quaternion | null,
): void {
  const spine = vrm.humanoid?.getNormalizedBoneNode('spine')
  const chest = vrm.humanoid?.getNormalizedBoneNode('chest')
  const upperChest = vrm.humanoid?.getNormalizedBoneNode('upperChest')

  let topTorso: Object3D = hips
  if (spine && chest) {
    _invQuat.copy(hipsWorldQuat).invert()
    _relQuat.copy(_invQuat).multiply(chestWorldQuat)
    ensureShortestArc(_relQuat)
    spine.quaternion.copy(_identityQuat).slerp(_relQuat, 0.4)
    spine.updateMatrixWorld(true)
    applyWorldRotationToBone(chest, chestWorldQuat)
    chest.updateMatrixWorld(true)
    if (upperChest) {
      upperChest.quaternion.identity()
      upperChest.updateMatrixWorld(true)
      topTorso = upperChest
    } else {
      topTorso = chest
    }
  } else if (spine) {
    applyWorldRotationToBone(spine, chestWorldQuat)
    spine.updateMatrixWorld(true)
    if (upperChest) {
      upperChest.quaternion.identity()
      upperChest.updateMatrixWorld(true)
      topTorso = upperChest
    } else {
      topTorso = spine
    }
  }

  if (headVrmWorldQuat) {
    applyNeckAndHeadRotation(vrm, topTorso, headVrmWorldQuat)
  }
}

function applyHipsAndHeadUpperBody(
  vrm: VRM,
  hips: Object3D,
  hipsWorldQuat: Quaternion,
  hasHipsPos: boolean,
  headWorldPos: Vector3 | null,
  headVrmWorldQuat: Quaternion | null,
): void {
  const spine = vrm.humanoid?.getNormalizedBoneNode('spine')
  const chest = vrm.humanoid?.getNormalizedBoneNode('chest')
  const upperChest = vrm.humanoid?.getNormalizedBoneNode('upperChest')

  const torsoBones: Object3D[] = []
  if (spine) torsoBones.push(spine)
  if (chest) torsoBones.push(chest)
  if (upperChest) torsoBones.push(upperChest)

  for (const bone of torsoBones) {
    bone.quaternion.identity()
    bone.updateMatrixWorld(true)
  }

  if (!headVrmWorldQuat) return

  _aimQuat.identity()
  if (hasHipsPos && headWorldPos && spine) {
    const restHead = getAvatarRestBonePosition(vrm, 'head', _restHeadVrm)
    const restEye = getAvatarRestEyePosition(vrm, _restEyeVrm)
    const restSpine = getAvatarRestBonePosition(vrm, 'spine', _restSpineVrm)
    if (restHead && restEye && restSpine) {
      _eyeOffsetWorld.copy(restEye).sub(restHead).applyQuaternion(headVrmWorldQuat)
      _targetHeadBoneWorldPos.copy(headWorldPos).sub(_eyeOffsetWorld)
      spine.getWorldPosition(_torsoRootWorldPos)
      _desiredSpineVec.copy(_targetHeadBoneWorldPos).sub(_torsoRootWorldPos)
      _restSpineVec.copy(restHead).sub(restSpine).applyQuaternion(hipsWorldQuat)

      if (_desiredSpineVec.length() >= 0.05 && _restSpineVec.length() >= 0.05) {
        _desiredSpineVec.normalize()
        _restSpineVec.normalize()
        const dot = Math.max(-1, Math.min(1, _restSpineVec.dot(_desiredSpineVec)))
        if (dot > -0.999) {
          _aimQuat.setFromUnitVectors(_restSpineVec, _desiredSpineVec)
          ensureShortestArc(_aimQuat)
          const angle = 2 * Math.acos(Math.min(1, _aimQuat.w))
          if (angle > MAX_SPINE_AIM_ANGLE && angle > 1e-6) {
            const half = Math.sin(angle / 2)
            _aimAxis.set(_aimQuat.x / half, _aimQuat.y / half, _aimQuat.z / half).normalize()
            _aimQuat.setFromAxisAngle(_aimAxis, MAX_SPINE_AIM_ANGLE)
          }
        }
      }
    }
  }

  _targetTorsoWorldQuat.copy(_aimQuat).multiply(hipsWorldQuat)
  _invQuat.copy(_targetTorsoWorldQuat).invert()
  _relQuat.copy(_invQuat).multiply(headVrmWorldQuat)
  ensureShortestArc(_relQuat)

  // 背骨で頭向きへの追従残差の 40% を受け持ち、残りを首・頭へ逃がして自然な体幹ひねりにする
  _stepQuat.copy(_identityQuat).slerp(_relQuat, 0.4)
  _finalTorsoWorldQuat.copy(_targetTorsoWorldQuat).multiply(_stepQuat)

  let topTorso: Object3D = hips
  if (torsoBones.length > 0) {
    _invQuat.copy(hipsWorldQuat).invert()
    _relQuat.copy(_invQuat).multiply(_finalTorsoWorldQuat)
    ensureShortestArc(_relQuat)
    const share = 1 / torsoBones.length
    for (let i = 0; i < torsoBones.length - 1; i++) {
      torsoBones[i].quaternion.copy(_identityQuat).slerp(_relQuat, share)
      torsoBones[i].updateMatrixWorld(true)
    }
    const lastTorso = torsoBones[torsoBones.length - 1]
    applyWorldRotationToBone(lastTorso, _finalTorsoWorldQuat)
    lastTorso.updateMatrixWorld(true)
    topTorso = lastTorso
  }

  applyNeckAndHeadRotation(vrm, topTorso, headVrmWorldQuat)
}

/**
 * 上半身を解いたあとのアバターの目が `headWorldPos`（HMD）に重なるよう、腰を平行移動する。
 *
 * 背骨は長さを変えずに向きだけを頭へ向けるため、体を丸めた姿勢では頭が HMD に届かず、
 * 視点がアバターの首や胸に埋まる。視点と頭のずれは違和感と酔いに直結するので、
 * 腰トラッカーとの一致より頭を優先する（かがむと腰がトラッカーから離れる）。
 * 脚・腕の IK はこのあとに解くので、足と手はトラッカーに届いたままになる。
 */
function moveHipsToReachHead(vrm: VRM, hips: Object3D, headWorldPos: Vector3): void {
  const head = vrm.humanoid?.getNormalizedBoneNode('head')
  const restHead = getAvatarRestBonePosition(vrm, 'head', _restHeadVrm)
  const restEye = getAvatarRestEyePosition(vrm, _restEyeVrm)
  if (!head || !restHead || !restEye) return

  // 正規化ボーンは基本姿勢で回転を持たないので、基本姿勢での頭→目の差がそのまま頭ローカルの目位置になる
  _headEyeOffsetLocal.copy(restEye).sub(restHead)
  head.updateWorldMatrix(true, false)
  head.localToWorld(_currentEyeWorldPos.copy(_headEyeOffsetLocal))

  hips.getWorldPosition(_hipsShiftedWorldPos).add(headWorldPos).sub(_currentEyeWorldPos)
  if (hips.parent) {
    hips.parent.updateWorldMatrix(true, false)
    hips.parent.worldToLocal(_hipsShiftedWorldPos)
  }
  hips.position.copy(_hipsShiftedWorldPos)
  hips.updateMatrixWorld(true)
}

/**
 * 正規化済みトラッカー（3 点〜11 点 FBT）から VRM 1.0 アバター全体の姿勢（腰・胴・頭・脚・腕・手）を更新する。
 *
 * @param vrm - 対象の VRM 1.0 モデル。
 * @param trackers - 部位ごとの正規化済みトラッカー姿勢マップ。
 * @param options - トラッキング空間、経過時間、3 点フォールバック用の設定。
 * @remarks
 * - `hips` トラッカーがある場合は腰と体幹を実トラッカー基準で駆動する（`chest` があれば胸ボーンも反映）。
 *   `head` の位置もある場合は、アバターの目が `head` に重なるよう最後に腰を平行移動するため、
 *   体を丸めた姿勢では腰が `hips` トラッカーから離れる。
 * - `hips` トラッカーが無い場合は 3 点モード（{@link updateBodyYaw} / {@link applyUpperBodyRotation} / {@link updateHipsFromHeadTracking}）へフォールバックする。
 * - `leftFoot` / `rightFoot` がある場合は脚 Two-Bone IK（膝トラッカーがあればポールに使用）と足首回転を適用する。
 */
export function applyFullBodyTracking(
  vrm: VRM,
  trackers: Partial<Record<TrackerRole, TrackerPose>>,
  options: FullBodyTrackingOptions,
): void {
  const { space, delta } = options
  const humanoid = vrm.humanoid
  if (!humanoid) return

  const headPose = trackers.head
  const headWorldPos = headPose?.position
    ? xrLocalToWorldPosition(headPose.position, space, _headWorldPos)
    : null
  const headWorldQuat = headPose?.rotation
    ? xrLocalToWorldRotation(headPose.rotation, space, _headWorldQuat)
    : null
  const headVrmWorldQuat = headWorldQuat
    ? _headVrmWorldQuat.copy(headWorldQuat).multiply(VRM_FACING_OFFSET)
    : null

  const hipsPose = trackers.hips
  const chestPose = trackers.chest
  const hasFootTrackers = Boolean(trackers.leftFoot || trackers.rightFoot)
  const hips = humanoid.getNormalizedBoneNode('hips')

  vrm.scene.updateMatrixWorld(true)

  if (hipsPose && hips) {
    if (hipsPose.position) {
      xrLocalToWorldPosition(hipsPose.position, space, _hipsWorldPos)
      if (hips.parent) {
        hips.parent.updateWorldMatrix(true, false)
        hips.parent.worldToLocal(_hipsWorldPos)
      }
      hips.position.copy(_hipsWorldPos)
    } else if (headWorldPos) {
      const restHips =
        options.initialHipsPos ?? getAvatarRestHipsPosition(vrm, _fallbackRestHipsPos)
      if (restHips) {
        const headOffset = computeHeadOffsetFromRestPose(vrm, headWorldPos, _relativeHeadChange)
        if (headOffset) {
          hips.position.copy(restHips).add(headOffset)
        }
      }
    }

    if (hipsPose.rotation) {
      xrLocalToWorldRotation(hipsPose.rotation, space, _hipsWorldQuat).multiply(VRM_FACING_OFFSET)
      applyWorldRotationToBone(hips, _hipsWorldQuat)
      hips.updateMatrixWorld(true)
    } else if (headWorldQuat) {
      const head = extractHeadRotationFromCamera(vrm, headWorldQuat)
      const leftHandWorld = trackers.leftHand?.position
        ? xrLocalToWorldPosition(trackers.leftHand.position, space, _leftHandWorld)
        : null
      const rightHandWorld = trackers.rightHand?.position
        ? xrLocalToWorldPosition(trackers.rightHand.position, space, _rightHandWorld)
        : null
      updateBodyYaw(vrm, head.yaw, leftHandWorld, rightHandWorld, delta, options.bodyYaw)
      hips.getWorldQuaternion(_hipsWorldQuat)
    } else {
      hips.getWorldQuaternion(_hipsWorldQuat)
    }

    if (chestPose?.rotation) {
      xrLocalToWorldRotation(chestPose.rotation, space, _chestWorldQuat).multiply(VRM_FACING_OFFSET)
      applyChestTrackerUpperBody(vrm, hips, _hipsWorldQuat, _chestWorldQuat, headVrmWorldQuat)
    } else {
      applyHipsAndHeadUpperBody(
        vrm,
        hips,
        _hipsWorldQuat,
        Boolean(hipsPose.position),
        headWorldPos,
        headVrmWorldQuat,
      )
    }

    if (headWorldPos) moveHipsToReachHead(vrm, hips, headWorldPos)
  } else {
    // 3 点フォールバック（hips トラッカーが無い構成）
    const restHips = options.initialHipsPos ?? getAvatarRestHipsPosition(vrm, _fallbackRestHipsPos)
    const legLength = options.legLength ?? measureLegLength(vrm)

    if (headWorldQuat) {
      const head = extractHeadRotationFromCamera(vrm, headWorldQuat)
      const leftHandWorld = trackers.leftHand?.position
        ? xrLocalToWorldPosition(trackers.leftHand.position, space, _leftHandWorld)
        : null
      const rightHandWorld = trackers.rightHand?.position
        ? xrLocalToWorldPosition(trackers.rightHand.position, space, _rightHandWorld)
        : null
      const bodyYaw = updateBodyYaw(
        vrm,
        head.yaw,
        leftHandWorld,
        rightHandWorld,
        delta,
        options.bodyYaw,
      )
      applyUpperBodyRotation(
        vrm,
        wrapAngle(head.yaw - bodyYaw),
        head.pitch,
        head.roll,
        options.torsoBend,
      )
    }

    if (headWorldPos && restHips) {
      const headOffset = computeHeadOffsetFromRestPose(vrm, headWorldPos, _relativeHeadChange)
      updateHipsFromHeadTracking(
        vrm,
        headOffset,
        restHips,
        options.isRapidMovement ?? false,
        legLength,
        options.torsoBend,
      )
    }

    if (chestPose?.rotation && hips) {
      hips.getWorldQuaternion(_hipsWorldQuat)
      xrLocalToWorldRotation(chestPose.rotation, space, _chestWorldQuat).multiply(VRM_FACING_OFFSET)
      applyChestTrackerUpperBody(vrm, hips, _hipsWorldQuat, _chestWorldQuat, headVrmWorldQuat)
    }
  }

  vrm.scene.updateWorldMatrix(true, true)
  if (hips) hips.getWorldQuaternion(_bodyWorldQuat)
  else vrm.scene.getWorldQuaternion(_bodyWorldQuat)

  if (hasFootTrackers) {
    applyLegIK(vrm, trackers, _bodyWorldQuat, space)
    applyFootRotation(vrm, trackers, space?.rotation)
    _fbtLegActiveVrms.add(vrm)
  } else if (_fbtLegActiveVrms.has(vrm)) {
    resetLegBones(vrm)
    _fbtLegActiveVrms.delete(vrm)
  } else if (hipsPose) {
    // 腰トラッカーあり・足トラッカーなし時は直前の 3 点しゃがみ膝曲げが残らないように戻す
    resetLegBones(vrm)
  }

  vrm.scene.updateWorldMatrix(true, true)
  applyArmIK(vrm, trackers, _bodyWorldQuat, space)
  applyHandRotation(vrm, trackers, space?.rotation)
}
