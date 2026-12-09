import type { VRM } from '@pixiv/three-vrm'
import { Vector3 } from 'three'

/**
 * 腰（hips）の yaw を頭と両手から推定するときの設定
 * yaw はすべて vrm.scene のローカル（アバターは +Z を向く。extractHeadRotationFromCamera の yaw と同じ）で、rad
 */
export interface BodyYawConfig {
  /** 頭と腰の yaw の差の上限。これを超えたら、腰をすぐ頭の側へ回す（首がねじれすぎないように） */
  maxHeadTwist: number
  /** 目標との差がこれ以下なら腰を回さない（頭を少し振っただけで体が回らないように） */
  followDeadzone: number
  /** 遊びを超えた分へ近づく速さ（1/s）。1 − exp(−followRate × delta) の割合ずつ近づく */
  followRate: number
  /** 両手から求めた向きを、頭の向きにどれだけ混ぜるか（0〜1） */
  handWeight: number
  /** 両手の水平な間隔がこれ以下なら、両手の向きは使わない（m、scene ローカル） */
  handSpreadMin: number
  /** 両手の水平な間隔がこれ以上なら、両手の向きを handWeight いっぱいに使う（m、scene ローカル） */
  handSpreadMax: number
}

const DEG = Math.PI / 180

export const DEFAULT_BODY_YAW: BodyYawConfig = {
  maxHeadTwist: 60 * DEG,
  followDeadzone: 20 * DEG,
  followRate: 3,
  handWeight: 0.7,
  handSpreadMin: 0.15,
  handSpreadMax: 0.35,
}

/** 角度を -π〜π に丸める */
export function wrapAngle(angle: number): number {
  const twoPi = Math.PI * 2
  let a = (angle + Math.PI) % twoPi
  if (a < 0) a += twoPi
  return a - Math.PI
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * 両手の位置（scene ローカル）から、体の前の yaw と、それをどれだけ信じてよいか（0〜1）を求める
 * 右手から左手へのベクトルに直交する水平の向きを前とする（VRM 1.0 はアバターの左が +X なので、左 − 右 と上の外積が前）。
 * 両手が近いと向きが定まらないので、水平の間隔で handSpreadMin〜handSpreadMax の smoothstep を重みにする
 */
export function computeHandsForwardYaw(
  leftHand: Vector3 | null,
  rightHand: Vector3 | null,
  config: BodyYawConfig = DEFAULT_BODY_YAW,
): { yaw: number; weight: number } {
  if (!leftHand || !rightHand) return { yaw: 0, weight: 0 }
  const dx = leftHand.x - rightHand.x
  const dz = leftHand.z - rightHand.z
  const spread = Math.hypot(dx, dz)
  const weight = smoothstep(config.handSpreadMin, config.handSpreadMax, spread)
  if (weight === 0) return { yaw: 0, weight: 0 }
  // (dx, 0, dz) × (0, 1, 0) = (−dz, 0, dx)。yaw は前 (sin, 0, cos) の角度
  return { yaw: Math.atan2(-dz, dx), weight }
}

/**
 * 頭の yaw と両手の向きから、腰が向かう目標の yaw を求める
 * 両手の向きが頭の向きから 60° を超えて離れると混ぜる量を減らし、90° 以上では使わない
 * （腕を交差させたときなど、両手の向きが逆になっても体が後ろを向かないように）
 */
export function computeTargetBodyYaw(
  headYaw: number,
  hands: { yaw: number; weight: number },
  config: BodyYawConfig = DEFAULT_BODY_YAW,
): number {
  if (hands.weight === 0 || config.handWeight === 0) return wrapAngle(headYaw)
  const diff = wrapAngle(hands.yaw - headYaw)
  const agreement = smoothstep(0, 0.5, Math.cos(diff))
  return wrapAngle(headYaw + diff * hands.weight * agreement * config.handWeight)
}

/**
 * 腰の yaw を 1 フレーム進める
 * - 目標との差のうち followDeadzone を超えた分へ、1 − exp(−followRate × delta) の割合で近づく
 * - そのあと、頭との差が maxHeadTwist を超えていれば、ちょうど maxHeadTwist になるところまで回す
 */
export function stepBodyYaw(
  current: number,
  target: number,
  headYaw: number,
  delta: number,
  config: BodyYawConfig = DEFAULT_BODY_YAW,
): number {
  const error = wrapAngle(target - current)
  const excess = Math.sign(error) * Math.max(0, Math.abs(error) - config.followDeadzone)
  const alpha = 1 - Math.exp(-config.followRate * Math.max(0, delta))
  let next = current + excess * alpha

  const twist = wrapAngle(headYaw - next)
  if (Math.abs(twist) > config.maxHeadTwist) {
    next = headYaw - Math.sign(twist) * config.maxHeadTwist
  }
  return wrapAngle(next)
}

const _bodyYawByVrm = new WeakMap<VRM, number>()
const _leftLocal = new Vector3()
const _rightLocal = new Vector3()
const _yAxis = new Vector3(0, 1, 0)

/** updateBodyYaw が覚えている腰の yaw を消す。次に呼んだとき、頭の向きから始め直す（アバター切り替えやセッション再入場時など） */
export function resetBodyYaw(vrm: VRM): void {
  _bodyYawByVrm.delete(vrm)
  vrm.humanoid?.getNormalizedBoneNode('hips')?.quaternion.identity()
}

/**
 * 頭の yaw と両手のワールド位置から腰の yaw を推定し、hips の回転（Y 軸回りだけ）に書く
 * 腰の yaw は VRM ごとに覚えておき、毎フレームなめらかに追わせる（stepBodyYaw）。初回は頭の向きから始める。
 *
 * 書いたあとは、上半身へ頭と腰の差だけを渡す:
 * `applyUpperBodyRotation(vrm, wrapAngle(headYaw - bodyYaw), pitch, roll)`。
 * updateHipsFromHeadTracking は hips の回転を読むので、この関数のあとに呼ぶ
 * @param headYaw extractHeadRotationFromCamera の yaw（vrm.scene ローカル）
 * @param leftHandWorld 左手のワールド位置（無ければ頭の向きだけで決める）
 * @param delta 前のフレームからの秒数
 * @returns 腰の yaw（vrm.scene ローカル、rad）
 */
export function updateBodyYaw(
  vrm: VRM,
  headYaw: number,
  leftHandWorld: Vector3 | null,
  rightHandWorld: Vector3 | null,
  delta: number,
  config: BodyYawConfig = DEFAULT_BODY_YAW,
): number {
  const hips = vrm.humanoid?.getNormalizedBoneNode('hips')
  if (!hips) return 0

  let left: Vector3 | null = null
  let right: Vector3 | null = null
  if (leftHandWorld && rightHandWorld) {
    vrm.scene.updateWorldMatrix(true, false)
    left = vrm.scene.worldToLocal(_leftLocal.copy(leftHandWorld))
    right = vrm.scene.worldToLocal(_rightLocal.copy(rightHandWorld))
  }

  const target = computeTargetBodyYaw(headYaw, computeHandsForwardYaw(left, right, config), config)
  const current = _bodyYawByVrm.get(vrm)
  const next = current === undefined ? target : stepBodyYaw(current, target, headYaw, delta, config)
  _bodyYawByVrm.set(vrm, next)

  hips.quaternion.setFromAxisAngle(_yAxis, next)
  hips.updateMatrixWorld(true)
  return next
}
