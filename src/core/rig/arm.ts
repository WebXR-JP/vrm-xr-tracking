import { Euler, Quaternion as Quat, type Quaternion, Vector3 } from 'three'
import type { ControllerTransform } from '../types.js'
import {
  CONTROLLER_ROTATION_OFFSET_LEFT,
  CONTROLLER_ROTATION_OFFSET_RIGHT,
  getGripLocalOffset,
  HAND_TRACKING_ROTATION_OFFSET_LEFT,
  HAND_TRACKING_ROTATION_OFFSET_RIGHT,
} from '../vrIK.js'
import {
  clamp,
  DEG,
  rotationBetweenFrames,
  smoothstep,
  solveMiddleJoint,
  twistAngle,
} from './math.js'
import type { ArmBones, Side } from './skeleton.js'

// トラッキングの向き → 手のボーンの向き
const HAND_OFFSET: Record<Side, { grip: Quaternion; wrist: Quaternion }> = {
  left: {
    grip: CONTROLLER_ROTATION_OFFSET_LEFT,
    wrist: HAND_TRACKING_ROTATION_OFFSET_LEFT.clone().multiply(CONTROLLER_ROTATION_OFFSET_LEFT),
  },
  right: {
    grip: CONTROLLER_ROTATION_OFFSET_RIGHT,
    wrist: HAND_TRACKING_ROTATION_OFFSET_RIGHT.clone().multiply(CONTROLLER_ROTATION_OFFSET_RIGHT),
  },
}

/** 手が見つかった・見失ったとき、トラッキングの姿勢と腕を下ろした姿勢の間を移る時間（秒） */
const TRACKING_BLEND_TIME = 0.4

// 鎖骨を動かす量の上限
const MAX_SHOULDER_RAISE = 28 * DEG
const MAX_SHOULDER_LOWER = 4 * DEG
const MAX_SHOULDER_FORWARD = 24 * DEG
const MAX_SHOULDER_BACK = 10 * DEG

/** 伸び切る手前のこの幅（腕の長さに対する比率）で、なめらかに伸びを止める。肘が急に伸びて見えないように */
const REACH_SOFTNESS = 0.02
/** 肘の曲げの上限で決まる、肩と手首の最短の距離（腕の長さに対する比率） */
const MIN_REACH = 0.18

/** 手首のひねりに合わせて肘を回す量の最大 */
const MAX_ELBOW_SWIVEL = 25 * DEG
/** 手首のひねりのうち、前腕に持たせる割合 */
const FOREARM_TWIST_SHARE = 0.5

/**
 * 手がどちらにあるとき、肘をどちらへ張り出すかの見本（胸から見た向き。x は体の外側が +、y は上、z は前）
 *
 * 見本の間は、手の向きとの近さで重みを付けて混ぜる。どこか 1 つの向きを固定のヒントにすると、
 * 手がその向きに来たとき（気をつけの姿勢など）に肘の向きが決まらず、急に裏返る。
 * 混ぜても、向きが決まらない点はどこかに必ず残る（球面の性質）。手が届きにくい、背中の内側の上に来るようにしてある
 */
const ELBOW_SAMPLES: readonly { hand: Vector3; elbow: Vector3 }[] = (
  [
    // 下（気をつけ）: 肘は後ろ、少し外
    [0, -1, 0, 0.35, 0, -1],
    // 前: 肘は下、少し外
    [0, 0, 1, 0.35, -1, 0],
    // 横（T ポーズ）: 肘は後ろ、少し下
    [1, 0, 0, 0, -0.35, -0.95],
    // 横の後ろ: 肘は内側の後ろ
    [0.7, 0, -0.7, -0.7, 0.15, -0.7],
    // 横の上: 肘は外の下、少し後ろ
    [0.7, 0.7, 0, 0.6, -0.6, -0.5],
    // 上（ばんざい）: 肘は外、少し前
    [0, 1, 0, 1, 0, 0.3],
    // 前の上: 肘は外と下
    [0, 0.7, 0.7, 0.7, -0.5, 0.5],
    // 反対側の前（腕組み）: 肘は下、外
    [-0.7, 0, 0.7, 0.4, -0.85, 0.4],
    // 反対側の下（おなかの前）: 肘は外、後ろ
    [-0.5, -0.8, 0.3, 1, -0.4, -0.5],
    // 後ろの下: 肘は後ろの上、外
    [0.2, -0.7, -0.7, 0.1, 0.7, -0.7],
    // 頭の後ろ: 肘は外の上
    [-0.2, 0.8, -0.6, 1, 0.3, 0.1],
  ] as const
).map(([hx, hy, hz, ex, ey, ez]) => ({
  hand: new Vector3(hx, hy, hz).normalize(),
  elbow: new Vector3(ex, ey, ez).normalize(),
}))
/** 見本の混ざりの鋭さ（大きいほど近い見本だけを使う） */
const ELBOW_SAMPLE_SHARPNESS = 4

const _mirrored = new Vector3()

/**
 * 手の向き（肩から見た単位ベクトル、胸のローカル）から、肘を張り出す向きを求める
 * 結果は handDirection に直交する単位ベクトル。outward は左腕 +1・右腕 -1
 */
export function computeElbowDirection(
  handDirection: Vector3,
  outward: number,
  out: Vector3,
): Vector3 {
  const dir = _mirrored.set(handDirection.x * outward, handDirection.y, handDirection.z)
  out.set(0, 0, 0)
  for (const sample of ELBOW_SAMPLES) {
    out.addScaledVector(sample.elbow, Math.exp(ELBOW_SAMPLE_SHARPNESS * (sample.hand.dot(dir) - 1)))
  }
  out.addScaledVector(dir, -out.dot(dir)).normalize()
  out.x *= outward
  return out
}

/** 肩から手首までの距離を、腕が届く範囲になめらかに収める */
export function softenReach(distance: number, armLength: number): number {
  const softness = armLength * REACH_SOFTNESS
  const start = armLength - softness
  const limited =
    distance <= start ? distance : armLength - softness * Math.exp(-(distance - start) / softness)
  return clamp(limited, armLength * MIN_REACH, armLength * 0.9995)
}

/** 前腕に持たせるひねり。±180° の境目で跳ばないよう、大きくひねるほど持たせる量を減らす */
export function computeForearmTwist(handTwist: number): number {
  const fade = 1 - smoothstep(120 * DEG, 180 * DEG, Math.abs(handTwist))
  return handTwist * FOREARM_TWIST_SHARE * fade
}

/** 骨の長さや向きなど、基本姿勢だけで決まる値 */
interface ArmRest {
  outward: number
  upperLength: number
  lowerLength: number
  upperDirection: Vector3
  lowerDirection: Vector3
  gripOffset: Vector3
}

function readArmRest(bones: ArmBones, side: Side): ArmRest {
  return {
    outward: side === 'left' ? 1 : -1,
    upperLength: bones.lowerArm.position.length(),
    lowerLength: bones.hand.position.length(),
    upperDirection: bones.lowerArm.position.clone().normalize(),
    lowerDirection: bones.hand.position.clone().normalize(),
    gripOffset: getGripLocalOffset(bones.hand, bones.middleProximal, new Vector3()),
  }
}

/** 基本姿勢（T ポーズ）で肘が張り出す向き。前腕は前へ曲がるので、肘は後ろ */
const REST_ELBOW = new Vector3(0, 0, -1)
/** 腕を下ろした姿勢の手首の向き（肩から見て。x は外側）と、肩からの距離（腕の長さに対する比率） */
const RELAXED_DIRECTION = new Vector3(0.2, -1, 0.12).normalize()
const RELAXED_REACH = 0.96

// 再利用オブジェクト（GC 回避）
const _euler = new Euler()
const _shoulderPos = new Vector3()
const _shoulderQuat = new Quat()
const _chestInverse = new Quat()
const _toHand = new Vector3()
const _handInChest = new Vector3()
const _elbowSide = new Vector3()
const _elbow = new Vector3()
const _forearm = new Vector3()
const _wrist = new Vector3()
const _handQuat = new Quat()
const _upperQuat = new Quat()
const _lowerQuat = new Quat()
const _relative = new Quat()
const _swivel = new Quat()
const _axis = new Vector3()

/**
 * 片腕を、鎖骨 → 上腕 → 前腕 → 手 の順に解く。座標はすべて vrm.scene のローカル
 */
export class ArmSolver {
  private readonly rest: ArmRest
  /** 最後に見えていた手首の位置と手の向き（見失ったあと、ここから腕を下ろす） */
  private readonly trackedWrist = new Vector3()
  private readonly trackedHand = new Quat()
  /** 0 = 腕を下ろした姿勢、1 = トラッキングどおり */
  private weight = 0
  private isInitialized = false

  constructor(
    private readonly bones: ArmBones,
    private readonly side: Side,
  ) {
    this.rest = readArmRest(bones, side)
  }

  reset(): void {
    this.isInitialized = false
  }

  /**
   * @param chestPos 鎖骨（無ければ上腕）の親の骨の位置
   * @param chestQuat 同じ骨の向き
   * @param target 手のトラッキング（vrm.scene のローカルに直したもの）。見えていなければ null
   */
  update(
    chestPos: Vector3,
    chestQuat: Quaternion,
    target: ControllerTransform | null,
    delta: number,
  ): void {
    this.updateTracking(target, delta)
    const { bones, rest } = this
    const armLength = rest.upperLength + rest.lowerLength
    const isTracked = this.weight > 0

    // 1. 鎖骨: 動かす前の肩から見た手の向きで、上げ下げと前後の量を決める
    _chestInverse.copy(chestQuat).invert()
    _shoulderQuat.identity()
    if (bones.shoulder) {
      _shoulderPos.copy(bones.shoulder.position).add(bones.upperArm.position)
      this.resolveWristInChest(chestPos, armLength, isTracked, _handInChest)
      _handInChest.sub(_shoulderPos)
      this.solveShoulder(_handInChest, armLength, _shoulderQuat)
      bones.shoulder.quaternion.copy(_shoulderQuat)
      _shoulderPos
        .copy(bones.upperArm.position)
        .applyQuaternion(_shoulderQuat)
        .add(bones.shoulder.position)
    } else {
      _shoulderPos.copy(bones.upperArm.position)
      this.resolveWristInChest(chestPos, armLength, isTracked, _handInChest)
    }

    // 2. 上腕と前腕: 肘の向きを決めて解く。ここからは胸のローカルで計算する
    this.resolveWristInChest(chestPos, armLength, isTracked, _wrist)
    _toHand.copy(_wrist).sub(_shoulderPos)
    if (_toHand.lengthSq() < 1e-8) _toHand.copy(RELAXED_DIRECTION).multiplyScalar(1e-3)
    const distance = softenReach(_toHand.length(), armLength)
    _toHand.setLength(distance)
    _axis.copy(_toHand).divideScalar(distance)
    computeElbowDirection(_axis, rest.outward, _elbowSide)
    this.solveBones(_toHand, _elbowSide)

    // 3. 手首のひねりに合わせて、肩と手首を結ぶ線の回りに肘を回す（手首だけがひねられないように）
    if (isTracked) {
      _handQuat.copy(_chestInverse).multiply(this.trackedHand)
      const twist = this.measureHandTwist(_handQuat)
      _swivel.setFromAxisAngle(_axis, MAX_ELBOW_SWIVEL * Math.sin(twist) * this.weight)
      _elbowSide.applyQuaternion(_swivel)
      this.solveBones(_toHand, _elbowSide)
      // 見失っている間は、前腕にまっすぐ続く向きへ戻していく
      _handQuat.slerp(_lowerQuat, 1 - this.weight)
      const forearmTwist = computeForearmTwist(this.measureHandTwist(_handQuat))
      _lowerQuat.multiply(_swivel.setFromAxisAngle(rest.lowerDirection, forearmTwist))
    } else {
      _handQuat.copy(_lowerQuat)
    }

    // 4. 胸のローカルの向きを、親の骨から見た回転に直して書く
    bones.upperArm.quaternion.copy(_shoulderQuat).invert().multiply(_upperQuat)
    bones.lowerArm.quaternion.copy(_upperQuat).invert().multiply(_lowerQuat)
    bones.hand.quaternion.copy(_lowerQuat).invert().multiply(_handQuat)
  }

  private updateTracking(target: ControllerTransform | null, delta: number): void {
    if (target) {
      const offset = HAND_OFFSET[this.side]
      this.trackedHand
        .copy(target.rotation)
        .multiply(target.isHandTracking ? offset.wrist : offset.grip)
      this.trackedWrist.copy(target.position)
      // gripSpace の原点は握りこぶしの中心なので、手首まで戻す（wrist は手首そのもの）
      if (!target.isHandTracking) {
        this.trackedWrist.sub(_forearm.copy(this.rest.gripOffset).applyQuaternion(this.trackedHand))
      }
    }
    if (!this.isInitialized) {
      this.isInitialized = true
      this.weight = target ? 1 : 0
      return
    }
    const step = delta / TRACKING_BLEND_TIME
    this.weight = clamp(this.weight + (target ? step : -step), 0, 1)
  }

  /** 目標の手首の位置を胸のローカルで求める（見失っている間は、腕を下ろした位置へ寄せる） */
  private resolveWristInChest(
    chestPos: Vector3,
    armLength: number,
    isTracked: boolean,
    out: Vector3,
  ): Vector3 {
    out
      .copy(RELAXED_DIRECTION)
      .multiplyScalar(armLength * RELAXED_REACH)
      .setX(RELAXED_DIRECTION.x * armLength * RELAXED_REACH * this.rest.outward)
      .add(_shoulderPos)
    if (!isTracked) return out
    _forearm.copy(this.trackedWrist).sub(chestPos).applyQuaternion(_chestInverse)
    return out.lerp(_forearm, smoothstep(0, 1, this.weight))
  }

  private solveShoulder(toHand: Vector3, armLength: number, out: Quaternion): void {
    const { outward } = this.rest
    const distance = toHand.length()
    if (distance < 1e-6) return
    const up = toHand.y / distance
    const forward = toHand.z / distance
    const inward = Math.max(0, (-toHand.x * outward) / distance)
    const reach = smoothstep(0.5, 1, distance / armLength)

    // 肩より上へ手を上げるときは、肘を曲げていても鎖骨が上がる
    const raise =
      up > 0
        ? MAX_SHOULDER_RAISE * smoothstep(0, 1, up) * (0.4 + 0.6 * reach)
        : MAX_SHOULDER_LOWER * up * reach
    // 前へ伸ばす・体の反対側へ回すときは前へ、後ろへ引くときは後ろへ
    const protract =
      forward > 0
        ? MAX_SHOULDER_FORWARD * clamp(forward * forward + inward * 0.5, 0, 1) * reach
        : -MAX_SHOULDER_BACK * forward * forward * reach
    out.setFromEuler(_euler.set(0, -outward * protract, outward * raise, 'YZX'))
  }

  /** 上腕と前腕の向き（胸のローカル）を _upperQuat・_lowerQuat に求める */
  private solveBones(toHand: Vector3, elbowSide: Vector3): void {
    const { rest } = this
    solveMiddleJoint(toHand, elbowSide, rest.upperLength, rest.lowerLength, _elbow)
    _forearm.copy(toHand).sub(_elbow)
    rotationBetweenFrames(rest.upperDirection, REST_ELBOW, _elbow, elbowSide, _upperQuat)
    rotationBetweenFrames(rest.lowerDirection, REST_ELBOW, _forearm, elbowSide, _lowerQuat)
  }

  /** 前腕から見た、手のひねりの角度（T ポーズで手のひらを下に向けたときが 0） */
  private measureHandTwist(handQuat: Quaternion): number {
    _relative.copy(_lowerQuat).invert().multiply(handQuat)
    return twistAngle(_relative, this.rest.lowerDirection)
  }
}
