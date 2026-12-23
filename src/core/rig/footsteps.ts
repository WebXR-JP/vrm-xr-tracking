import { Quaternion, Vector3 } from 'three'
import { DEG, smoothstep, twistAngle } from './math.js'
import { SIDES, type Side } from './skeleton.js'

/** 踏み替えの設定。長さは脚の長さに対する比率、角度は rad、時間は秒 */
const STEP_DISTANCE = 0.15
const STEP_ANGLE = 28 * DEG
/** 体が止まってからこの時間がたったら、小さなずれでも足をそろえる */
const SETTLE_TIME = 0.35
const SETTLE_DISTANCE = 0.04
const SETTLE_ANGLE = 6 * DEG
const STEP_DURATION = 0.25
const STEP_LIFT = 0.07
/** 動く側・回る側の足から先に出すための、点数の上乗せ。逆の足から出すと脚が交差する */
const LEADING_FOOT_BONUS = 0.3
/**
 * 足と体の向きの差の上限。素早く振り返ると踏み替えが間に合わず、差が 180° に近づくと膝の向きが裏返る。
 * 超えた分は、つま先を滑らせて体に付いていかせる
 */
const MAX_FOOT_TWIST = 80 * DEG
/** 片足がここまで進んだら、もう片方の足を上げてよい */
const NEXT_STEP_PROGRESS = 0.75
/** 足を置く場所がこれより離れたら、踏み替えずに移す（テレポートなど） */
const SNAP_DISTANCE = 1.2
/** 歩きのクリップへ移る時間 */
const WALK_BLEND_TIME = 0.15
/** 体が止まっているとみなす速さ（m/s・rad/s） */
const STILL_SPEED = 0.12
const STILL_TURN_SPEED = 12 * DEG
/** 足が床から離れているとみなす高さ（m） */
const AIRBORNE_HEIGHT = 0.015

export interface FootPose {
  position: Vector3
  rotation: Quaternion
}

export const createFootPose = (): FootPose => ({
  position: new Vector3(),
  rotation: new Quaternion(),
})

interface FootState extends FootPose {
  /** 踏み替えを始めた場所 */
  from: FootPose
  /** 0〜1 で進み具合。踏み替えていなければ null */
  progress: number | null
}

const createFootState = (): FootState => ({
  ...createFootPose(),
  from: createFootPose(),
  progress: null,
})

const Y_AXIS = new Vector3(0, 1, 0)
const _outward = new Vector3()
const _moved = new Vector3()
const _turn = new Quaternion()

/**
 * 足を床に置いたままにし、体が離れたら片足ずつ踏み替える。
 * 移動している間は、歩きのクリップの足の位置をそのまま使う
 */
export class Footsteps {
  readonly feet: Record<Side, FootState> = { left: createFootState(), right: createFootState() }
  private readonly lastHome: Record<Side, FootPose> = {
    left: createFootPose(),
    right: createFootPose(),
  }
  private stillTime = 0
  private walkWeight = 0
  private isInitialized = false

  constructor(private readonly legLength: number) {}

  /** 次の update で、足を体の真下に置き直す */
  reset(): void {
    this.isInitialized = false
  }

  /** 足の座標の基準（vrm.scene）が動いた分を打ち消し、足を床の同じ場所に残す */
  shift(offset: Vector3): void {
    for (const side of SIDES) {
      const foot = this.feet[side]
      foot.position.add(offset)
      foot.from.position.add(offset)
      this.lastHome[side].position.add(offset)
    }
  }

  /**
   * @param home まっすぐ立ったときに足を置く場所
   * @param walk 足を床に固定せず、なめらかに合わせ続ける先（歩きのクリップの足など）。固定するなら null
   */
  update(home: Record<Side, FootPose>, walk: Record<Side, FootPose> | null, delta: number): void {
    if (!this.isInitialized || this.isFarFromHome(home)) {
      this.isInitialized = true
      this.stillTime = 0
      this.walkWeight = 0
      for (const side of SIDES) this.plant(side, home[side])
      this.rememberHome(home)
    }

    if (walk) {
      this.followWalk(walk, delta)
      this.rememberHome(home)
      return
    }
    // 歩き終えたところ: 足は今ある場所に残し、すぐにそろえ始める
    if (this.walkWeight > 0) {
      this.walkWeight = 0
      this.stillTime = SETTLE_TIME
    }

    this.updateStillTime(home, delta)
    for (const side of SIDES) this.advanceStep(side, home[side], delta)
    this.startSteps(home)
    for (const side of SIDES) this.limitTwist(this.feet[side], home[side])
  }

  private plant(side: Side, pose: FootPose): void {
    const foot = this.feet[side]
    foot.position.copy(pose.position)
    foot.rotation.copy(pose.rotation)
    foot.progress = null
  }

  private isFarFromHome(home: Record<Side, FootPose>): boolean {
    return SIDES.some(
      (side) =>
        this.feet[side].position.distanceTo(home[side].position) > this.legLength * SNAP_DISTANCE,
    )
  }

  private followWalk(walk: Record<Side, FootPose>, delta: number): void {
    const previous = this.walkWeight
    this.walkWeight = Math.min(1, previous + delta / WALK_BLEND_TIME)
    // 前のフレームの足から残りの割合だけ寄せる。walkWeight が 1 になるとクリップと一致する
    const ratio = previous >= 1 ? 1 : (this.walkWeight - previous) / (1 - previous)
    for (const side of SIDES) {
      const foot = this.feet[side]
      foot.progress = null
      foot.position.lerp(walk[side].position, ratio)
      foot.rotation.slerp(walk[side].rotation, ratio)
    }
  }

  private rememberHome(home: Record<Side, FootPose>): void {
    for (const side of SIDES) {
      this.lastHome[side].position.copy(home[side].position)
      this.lastHome[side].rotation.copy(home[side].rotation)
    }
  }

  private updateStillTime(home: Record<Side, FootPose>, delta: number): void {
    if (delta <= 0) return
    const last = this.lastHome.left
    const speed = last.position.distanceTo(home.left.position) / delta
    const turnSpeed = last.rotation.angleTo(home.left.rotation) / delta
    const isStill = speed < STILL_SPEED && turnSpeed < STILL_TURN_SPEED
    this.stillTime = isStill ? this.stillTime + delta : 0
    this.rememberHome(home)
  }

  private advanceStep(side: Side, home: FootPose, delta: number): void {
    const foot = this.feet[side]
    if (foot.progress === null) return
    foot.progress = Math.min(1, foot.progress + delta / STEP_DURATION)
    // 上げ始めの向きから補間するので、上限はそちらに掛ける。掛けないと、差が 180° を越えたとき逆回りになる
    this.limitTwist(foot.from, home)
    // 踏み替えている間も体は動くので、下ろす場所は毎フレームの足を置く場所にする
    const eased = smoothstep(0, 1, foot.progress)
    foot.position.lerpVectors(foot.from.position, home.position, eased)
    foot.rotation.slerpQuaternions(foot.from.rotation, home.rotation, eased)
    foot.position.y += Math.sin(Math.PI * foot.progress) * STEP_LIFT * this.legLength
    if (foot.progress >= 1) this.plant(side, home)
  }

  private startSteps(home: Record<Side, FootPose>): void {
    let next: Side | null = null
    let nextScore = 0
    for (const side of SIDES) {
      const foot = this.feet[side]
      if (foot.progress !== null) continue
      // 歩いている途中で止まると足が浮いている。もう片方を待たずに下ろす
      if (foot.position.y - home[side].position.y > AIRBORNE_HEIGHT) {
        this.beginStep(foot)
        continue
      }
      const distance = foot.position.distanceTo(home[side].position) / this.legLength
      const angle = foot.rotation.angleTo(home[side].rotation)
      const isSettling = this.stillTime >= SETTLE_TIME
      const needsStep =
        distance > (isSettling ? SETTLE_DISTANCE : STEP_DISTANCE) ||
        angle > (isSettling ? SETTLE_ANGLE : STEP_ANGLE)
      const score =
        distance / STEP_DISTANCE + angle / STEP_ANGLE + this.leadingFootBonus(side, home)
      if (needsStep && (!next || score > nextScore)) {
        next = side
        nextScore = score
      }
    }
    if (!next) return
    const other = this.feet[next === 'left' ? 'right' : 'left']
    if (other.progress !== null && other.progress < NEXT_STEP_PROGRESS) return
    this.beginStep(this.feet[next])
  }

  private limitTwist(foot: FootPose, home: FootPose): void {
    const angle = foot.rotation.angleTo(home.rotation)
    if (angle > MAX_FOOT_TWIST) foot.rotation.slerp(home.rotation, 1 - MAX_FOOT_TWIST / angle)
  }

  /** 体が動いた側・回った側の足なら +、反対の足なら − */
  private leadingFootBonus(side: Side, home: Record<Side, FootPose>): number {
    const foot = this.feet[side]
    const other = side === 'left' ? 'right' : 'left'
    _outward.copy(home[side].position).sub(home[other].position)
    _moved.copy(home[side].position).sub(foot.position)
    const slide = Math.sign(_moved.dot(_outward)) * (_moved.length() > 0.02 ? 1 : 0)
    // 上から見て左回り（Y 軸回りに +）なら左足から
    _turn.copy(foot.rotation).invert().multiply(home[side].rotation)
    const turn = twistAngle(_turn, Y_AXIS)
    const turnSide =
      Math.abs(turn) > SETTLE_ANGLE ? Math.sign(turn) * (side === 'left' ? 1 : -1) : 0
    return LEADING_FOOT_BONUS * (slide + turnSide)
  }

  private beginStep(foot: FootState): void {
    foot.from.position.copy(foot.position)
    foot.from.rotation.copy(foot.rotation)
    foot.progress = 0
  }
}
