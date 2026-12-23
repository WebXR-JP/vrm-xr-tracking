import type { Vector3 } from 'three'
import { DEG, normalizeAngle, smoothDampAngle, smoothstep } from './math.js'

/** 頭の向きに体（腰）を付いていかせるときの設定。角度は rad、時間は秒 */
export interface BodyTurnConfig {
  /** 体と目標の差がこれを超えたら、すぐ回し始める */
  startAngle: number
  /** 差がこれを超えたまま holdTime 続いたら、startAngle に届かなくても回し始める */
  holdAngle: number
  holdTime: number
  /** 回し始めてから追いつくまでのおおよその時間 */
  turnTime: number
  /** 移動しているときの追いつく時間（移動中は差の大きさに関係なく回す） */
  movingTurnTime: number
  /** 頭と体の差の上限。超えた分は遅れずに回す（首と背骨がねじれすぎないように） */
  maxTwist: number
  /** 両手から求めた体の向きを混ぜる割合（0〜1） */
  handWeight: number
}

export const DEFAULT_BODY_TURN: BodyTurnConfig = {
  startAngle: 25 * DEG,
  holdAngle: 10 * DEG,
  holdTime: 0.5,
  turnTime: 0.22,
  movingTurnTime: 0.12,
  maxTwist: 70 * DEG,
  handWeight: 0.3,
}

/** 両手の水平の間隔がこの範囲で、両手の向きを使う重みを 0〜1 に増やす（m） */
const HAND_SPREAD_MIN = 0.15
const HAND_SPREAD_MAX = 0.35
/** 回し終えたとみなす差と速さ */
const SETTLED_ANGLE = 1 * DEG
const SETTLED_SPEED = 5 * DEG

/**
 * 頭の向きと両手の位置から、体が向かう目標の向きを求める（どれも同じ座標系の yaw。+Z が 0）
 *
 * 両手を結ぶ線に直交する向きを、両手から見た体の正面とする。頭だけ横を向いて手は前に構えているときに、
 * 体を回しすぎないため。頭の向きから 60° を超えて離れたら使う量を減らし、90° 以上では使わない
 * （腕を交差させたときや、体ごと振り向いて手が遅れているときに引っ張られないように）
 */
export function resolveTargetBodyYaw(
  headYaw: number,
  leftHand: Vector3 | null,
  rightHand: Vector3 | null,
  handWeight: number,
): number {
  if (!leftHand || !rightHand || handWeight <= 0) return normalizeAngle(headYaw)
  const dx = leftHand.x - rightHand.x
  const dz = leftHand.z - rightHand.z
  const confidence = smoothstep(HAND_SPREAD_MIN, HAND_SPREAD_MAX, Math.hypot(dx, dz))
  if (confidence === 0) return normalizeAngle(headYaw)
  const diff = normalizeAngle(Math.atan2(-dz, dx) - headYaw)
  const agreement = smoothstep(0, 0.5, Math.cos(diff))
  return normalizeAngle(headYaw + diff * confidence * agreement * handWeight)
}

/**
 * 体の向きを、頭に少し遅れて付いていかせる
 *
 * 少し見回しただけで体ごと回ると落ち着かないので、差が小さいうちは回さない。回し始めたら、
 * 途中で止めずに目標まで回し切る（しきい値ちょうどで止まると、いつまでも体が斜めのままになる）
 */
export class BodyYawFollower {
  yaw = 0
  private velocity = 0
  private isTurning = false
  private heldTime = 0
  private isInitialized = false

  constructor(private readonly config: BodyTurnConfig) {}

  /** 次の update で、目標の向きから始め直す */
  reset(): void {
    this.isInitialized = false
  }

  /**
   * @param target 体が向かう向き（着席中は座席の正面の 0）
   * @param headYaw 頭の向き。target と別に、ねじれの上限に使う（着席中のように体を回さないときは null）
   * @param isImmediate 差の大きさに関係なく回す（移動中・着席中）
   */
  update(target: number, headYaw: number | null, isImmediate: boolean, delta: number): number {
    const { config } = this
    if (!this.isInitialized) {
      this.isInitialized = true
      this.yaw = normalizeAngle(target)
      this.velocity = 0
      this.isTurning = false
      this.heldTime = 0
      return this.yaw
    }

    const error = Math.abs(normalizeAngle(target - this.yaw))
    this.heldTime = error > config.holdAngle ? this.heldTime + delta : 0
    if (isImmediate || error > config.startAngle || this.heldTime > config.holdTime) {
      this.isTurning = true
    }

    if (this.isTurning) {
      const smoothTime = isImmediate ? config.movingTurnTime : config.turnTime
      const next = smoothDampAngle(this.yaw, target, this.velocity, smoothTime, delta)
      this.yaw = next.value
      this.velocity = next.velocity
      const isSettled =
        Math.abs(normalizeAngle(target - this.yaw)) < SETTLED_ANGLE &&
        Math.abs(this.velocity) < SETTLED_SPEED
      if (isSettled) {
        this.isTurning = false
        this.velocity = 0
      }
    }

    if (headYaw !== null) {
      const twist = normalizeAngle(headYaw - this.yaw)
      if (Math.abs(twist) > config.maxTwist) {
        this.yaw = normalizeAngle(headYaw - Math.sign(twist) * config.maxTwist)
      }
    }
    return this.yaw
  }
}
