import { Euler, type Object3D, Quaternion, Vector3 } from 'three'
import { computeTorsoBend, type TorsoBendConfig } from '../vrIK.js'
import { HEAD_TO_EYE_OFFSET } from '../xrOrigin.js'
import { DEG, smoothstep } from './math.js'
import type { RigSkeleton } from './skeleton.js'

/** 頭と体の向きの差（yaw）を持つ割合。残りは頭が持つ */
const YAW_SHARE = { spine: 0.12, chest: 0.18, upperChest: 0.12, neck: 0.25 } as const
/** 首かしげ（roll）を首が持つ割合。残りは頭が持つ */
const NECK_ROLL_SHARE = 0.4

/** 深くしゃがんだときに背中を前へ倒す量の最大。倒さないと、直立のまま真下へ沈んで見える */
const MAX_CROUCH_LEAN = 32 * DEG
/** 腰の落ちた量（脚の長さに対する比率）がこの範囲で、前へ倒す量を 0〜最大に増やす */
const CROUCH_LEAN_START = 0.08
const CROUCH_LEAN_FULL = 0.6
const LEAN_SHARE = { spine: 0.4, chest: 0.3, upperChest: 0.3 } as const

/** 頭の落ちた量から、しゃがみの前傾を求める */
export function computeCrouchLean(headDrop: number, legLength: number): number {
  if (!(legLength > 0)) return 0
  return MAX_CROUCH_LEAN * smoothstep(CROUCH_LEAN_START, CROUCH_LEAN_FULL, headDrop / legLength)
}

export interface SpinePose {
  /** 体（腰）から見た頭の向き */
  yaw: number
  /** 下向きが正 */
  pitch: number
  roll: number
  crouchLean: number
}

const _euler = new Euler()
const _torso = new Quaternion()
const _headTarget = new Quaternion()

/**
 * 背骨から頭までの回転を書く。腰から見た頭の向きは、必ず入力どおりになる
 * （途中の骨で回した分を、頭の回転で打ち消す）
 */
export function solveSpine(skeleton: RigSkeleton, pose: SpinePose, bendConfig: TorsoBendConfig) {
  const { spine, chest, upperChest, neck, head } = skeleton
  const { yaw, pitch, roll, crouchLean } = pose
  const lookDown = computeTorsoBend(pitch, bendConfig)
  const torso = _torso.identity()
  let applied = 0

  const write = (bone: Object3D | null, bend: number, yawShare: number, rollShare = 0): void => {
    if (!bone) return
    bone.quaternion.setFromEuler(_euler.set(bend, yaw * yawShare, roll * rollShare, 'YXZ'))
    torso.multiply(bone.quaternion)
    applied += bend
  }

  const upperBend = lookDown.upperChest + crouchLean * LEAN_SHARE.upperChest
  const chestBend = lookDown.chest + crouchLean * LEAN_SHARE.chest
  write(spine, lookDown.spine + crouchLean * LEAN_SHARE.spine, YAW_SHARE.spine)
  // upperChest が無いアバターが多いので、その分は chest に足して合計を変えない
  if (upperChest) {
    write(chest, chestBend, YAW_SHARE.chest)
    write(upperChest, upperBend, YAW_SHARE.upperChest)
  } else {
    write(chest, chestBend + upperBend, YAW_SHARE.chest + YAW_SHARE.upperChest)
  }
  write(neck, (pitch - applied) * bendConfig.neckShare, YAW_SHARE.neck, NECK_ROLL_SHARE)

  if (!head) return
  _headTarget.setFromEuler(_euler.set(pitch, yaw, roll, 'YXZ'))
  head.quaternion.copy(torso.invert()).multiply(_headTarget)
}

const _q = new Quaternion()
const _p = new Vector3()

/** 腰の回転 hipsQuat のとき、腰から見た目の位置（両目の中点。目の骨が無ければ頭から推定） */
export function eyeOffsetFromHips(
  skeleton: RigSkeleton,
  hipsQuat: Quaternion,
  out: Vector3,
): boolean {
  const { spineChain, head, leftEye, rightEye } = skeleton
  if (!head) return false
  out.set(0, 0, 0)
  _q.copy(hipsQuat)
  for (const bone of spineChain) {
    out.add(_p.copy(bone.position).applyQuaternion(_q))
    _q.multiply(bone.quaternion)
  }
  addEyeLocal(leftEye, rightEye, _p)
  out.add(_p.applyQuaternion(_q))
  return true
}

/** 基本姿勢での、腰から見た目の位置 */
export function restEyeOffsetFromHips(skeleton: RigSkeleton, out: Vector3): Vector3 {
  out.set(0, 0, 0)
  if (!skeleton.head) return out
  for (const bone of skeleton.spineChain) out.add(bone.position)
  addEyeLocal(skeleton.leftEye, skeleton.rightEye, _p)
  return out.add(_p)
}

function addEyeLocal(leftEye: Object3D | null, rightEye: Object3D | null, out: Vector3): void {
  if (leftEye && rightEye) {
    out.copy(leftEye.position).add(rightEye.position).multiplyScalar(0.5)
    return
  }
  out.set(0, HEAD_TO_EYE_OFFSET, 0)
}
