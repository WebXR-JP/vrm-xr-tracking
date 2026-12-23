import type { VRM } from '@pixiv/three-vrm'
import { type Object3D, Quaternion, Vector3 } from 'three'
import { clampHipsDropY } from '../tracking.js'
import type { ControllerTransform } from '../types.js'
import { computeTorsoBendProgress, DEFAULT_TORSO_BEND, type TorsoBendConfig } from '../vrIK.js'
import { ArmSolver } from './arm.js'
import {
  type BodyTurnConfig,
  BodyYawFollower,
  DEFAULT_BODY_TURN,
  resolveTargetBodyYaw,
} from './bodyYaw.js'
import { createFootPose, type FootPose, Footsteps } from './footsteps.js'
import { createHeadPose, resolveHeadPose } from './heading.js'
import { LegSolver } from './leg.js'
import { normalizeAngle } from './math.js'
import { type RigSkeleton, readSkeleton, SIDES, type Side } from './skeleton.js'
import { computeCrouchLean, eyeOffsetFromHips, restEyeOffsetFromHips, solveSpine } from './spine.js'

/** 1 フレーム分のトラッキング */
export interface AvatarRigInput {
  /** 頭の向き（vrm.scene のローカル、rad）。extractHeadRotationFromCamera の値。pitch は下向きが正 */
  headYaw: number
  headPitch: number
  headRoll: number
  /**
   * 頭が基準の位置（キャリブレーションしたとき）からどれだけ動いたか（vrm.scene のローカル）。
   * まだ分からない・このフレームだけ信用できない（テレポートの直後など）ときは null。前の値があればそれを使う
   */
  headOffset: Vector3 | null
  /** 左右の手の位置と向き（ワールド）。トラッキングできていない手は null（腕を下ろす） */
  leftHand: ControllerTransform | null
  rightHand: ControllerTransform | null
  /** スティックなどで移動しているか。true の間、脚はアニメーションの足の動きに合わせる */
  isMoving: boolean
  /**
   * 飛んでいる・跳んでいるなど、足が床に着いていないか（省くと false）。
   * true の間は、足を床に残さず体に付いていかせる
   */
  isAirborne?: boolean
  /**
   * 座っているときの腰の高さ（vrm.scene のローカル）。座っていなければ null。
   * 座っている間は体を正面に向けたままにし、脚はアニメーションに任せる
   */
  seatedHipsHeight: number | null
}

export interface AvatarRigConfig {
  bodyTurn?: Partial<BodyTurnConfig>
  torsoBend?: Partial<TorsoBendConfig>
}

/** 1 フレームの長さの上限（秒）。画面を止めて戻ったときに、ばねや踏み替えが跳ばないように */
const MAX_DELTA = 0.1

/** 背中を曲げて腰が後ろへ下がったとき、足がどれだけ付いていくか（0 = 頭の下に残る、1 = 腰の真下） */
const FEET_FOLLOW_HIPS = 0.55

const createFeet = (): Record<Side, FootPose> => ({
  left: createFootPose(),
  right: createFootPose(),
})

// 再利用オブジェクト（GC 回避）
const Y_AXIS = new Vector3(0, 1, 0)
const _headOffset = new Vector3()
const _eye = new Vector3()
const _pullBack = new Vector3()
const _forward = new Vector3()
const _up = new Vector3()
const _hipsQuat = new Quaternion()
const _head = createHeadPose()
const _headInHips = new Quaternion()
const _hipsPos = new Vector3()
const _standingHips = new Vector3()
const _pos = new Vector3()
const _quat = new Quaternion()
const _sceneQuatInverse = new Quaternion()
const _kneeForward = new Vector3()
const _rootShift = new Vector3()

/**
 * HMD と両手の 3 点から、VRM の全身の姿勢を作る
 *
 * 毎フレーム、次の順に呼ぶ:
 * 1. `beforeAnimation()`
 * 2. `mixer.update(delta)`（脚の歩きや座りのアニメーション。無ければ省いてよい）
 * 3. `update(input, delta)`
 * 4. `vrm.update(delta)`
 *
 * 計算はすべて vrm.scene のローカルで行う。使うワールド行列は、手をローカルに直すための vrm.scene のものだけ
 */
export class AvatarRig {
  private readonly skeleton: RigSkeleton | null
  private readonly bodyYaw: BodyYawFollower
  private readonly bodyTurn: BodyTurnConfig
  private readonly torsoBend: TorsoBendConfig
  /** 座っている間の背中の曲げ方。体を引いたり腰を落としたりすると、椅子からずれる */
  private readonly seatedTorsoBend: TorsoBendConfig
  private readonly arms: Record<Side, ArmSolver | null>
  private readonly legs: Record<Side, LegSolver | null>
  private readonly footsteps: Footsteps
  private readonly restEye = new Vector3()
  private readonly homeFeet = createFeet()
  private readonly walkFeet = createFeet()
  private readonly localHands: Record<Side, ControllerTransform> = {
    left: { position: new Vector3(), rotation: new Quaternion(), isHandTracking: false },
    right: { position: new Vector3(), rotation: new Quaternion(), isHandTracking: false },
  }
  /** アニメーションが書いた脚の回転の控え（beforeAnimation を参照） */
  private readonly animatedLegs: { bone: Object3D; rotation: Quaternion }[] = []
  private hasAnimatedLegs = false
  /** 最後に分かった頭の動き（reset の後、まだ分かっていなければ null） */
  private lastHeadOffset: Vector3 | null = null
  /** 前のフレームの vrm.scene の位置（ワールド） */
  private readonly lastRoot = new Vector3()
  private hasLastRoot = false

  constructor(
    private readonly vrm: VRM,
    config: AvatarRigConfig = {},
  ) {
    const skeleton = readSkeleton(vrm)
    this.skeleton = skeleton
    this.bodyTurn = { ...DEFAULT_BODY_TURN, ...config.bodyTurn }
    this.bodyYaw = new BodyYawFollower(this.bodyTurn)
    this.torsoBend = { ...DEFAULT_TORSO_BEND, ...config.torsoBend }
    this.seatedTorsoBend = { ...this.torsoBend, pullBack: 0, kneeDrop: 0 }
    this.footsteps = new Footsteps(skeleton?.legLength ?? 1)
    const arm = (side: Side) => {
      const bones = skeleton?.arms[side]
      return bones ? new ArmSolver(bones, side) : null
    }
    const leg = (side: Side) => {
      const bones = skeleton?.legs[side]
      return bones ? new LegSolver(bones) : null
    }
    this.arms = { left: arm('left'), right: arm('right') }
    this.legs = { left: leg('left'), right: leg('right') }
    if (!skeleton) return
    restEyeOffsetFromHips(skeleton, this.restEye)
    for (const side of SIDES) {
      const bones = skeleton.legs[side]
      if (!bones) continue
      for (const bone of [bones.upperLeg, bones.lowerLeg, bones.foot]) {
        this.animatedLegs.push({ bone, rotation: new Quaternion() })
      }
    }
  }

  /** いまの体（腰）の向き（vrm.scene のローカル、rad） */
  get currentBodyYaw(): number {
    return this.bodyYaw.yaw
  }

  /**
   * 覚えている体の向き・頭と足の位置・腕の状態を消し、次の update で今のトラッキングから始め直す。
   * アニメーションの脚の控えは消さない（止まった座りのポーズは、消すとミキサーが書き直さず失われる）。
   * VR に入ったとき・キャリブレーションし直したとき・全身のアニメーション（エモート）に任せていた間に呼ぶ
   */
  reset(): void {
    this.bodyYaw.reset()
    this.footsteps.reset()
    for (const side of SIDES) this.arms[side]?.reset()
    this.lastHeadOffset = null
    this.hasLastRoot = false
  }

  /**
   * 脚の骨を、アニメーションが最後に書いた回転へ戻す。mixer.update の直前に呼ぶ
   *
   * ミキサーは値が前のフレームと同じ骨を書き直さない（止まったポーズなど）。戻しておかないと、
   * 前のフレームに IK が書いた脚を、アニメーションの脚と取り違える
   */
  beforeAnimation(): void {
    if (!this.hasAnimatedLegs) return
    for (const { bone, rotation } of this.animatedLegs) bone.quaternion.copy(rotation)
  }

  update(input: AvatarRigInput, frameDelta: number): void {
    const { skeleton } = this
    if (!skeleton) return
    const delta = Math.min(Math.max(frameDelta, 0), MAX_DELTA)
    for (const { bone, rotation } of this.animatedLegs) rotation.copy(bone.quaternion)
    this.hasAnimatedLegs = true

    const isSeated = input.seatedHipsHeight !== null
    const hands = this.toLocalHands(input)
    resolveHeadPose(input.headYaw, input.headPitch, input.headRoll, _head)
    this.keepFeetInWorld(input)
    const yaw = this.updateBodyYaw(_head.yaw, input.isMoving, hands, isSeated, delta)
    _hipsQuat.setFromAxisAngle(Y_AXIS, yaw)
    _headInHips.copy(_hipsQuat).invert().multiply(_head.rotation)

    // 座っている人は頭が下がるのが普通なので、下がった分ではしゃがませない
    if (input.headOffset) {
      this.lastHeadOffset ??= new Vector3()
      this.lastHeadOffset.copy(input.headOffset)
    }
    const headOffset = this.lastHeadOffset ? _headOffset.copy(this.lastHeadOffset) : null
    if (headOffset && isSeated) headOffset.y = Math.max(0, headOffset.y)

    const bend = isSeated ? this.seatedTorsoBend : this.torsoBend
    solveSpine(
      skeleton,
      {
        headRotation: _headInHips,
        yaw: normalizeAngle(_head.yaw - yaw),
        pitch: _head.pitch,
        roll: _head.roll,
        crouchLean: headOffset ? computeCrouchLean(-headOffset.y, skeleton.legLength) : 0,
      },
      bend,
    )
    skeleton.hips.quaternion.copy(_hipsQuat)
    this.placeHips(skeleton, input, headOffset, bend)

    for (const side of SIDES) this.updateArm(skeleton, side, hands[side], delta)
    if (isSeated) {
      this.footsteps.reset()
      return
    }
    this.updateLegs(skeleton, input, headOffset, delta)
  }

  /**
   * vrm.scene が動いた分だけ足を戻し、床の同じ場所に残す。
   * 部屋の中を歩いた分で vrm.scene を動かしても、足が一緒に滑らず踏み替えて付いていくように。
   * スティックでの移動中と、足が床に着いていない間は、体と一緒に運ぶ
   */
  private keepFeetInWorld(input: AvatarRigInput): void {
    const { scene } = this.vrm
    if (this.hasLastRoot && !input.isMoving && !input.isAirborne) {
      this.footsteps.shift(scene.worldToLocal(_rootShift.copy(this.lastRoot)).setY(0))
    }
    this.lastRoot.setFromMatrixPosition(scene.matrixWorld)
    this.hasLastRoot = true
  }

  /** ワールドの手を vrm.scene のローカルに直す */
  private toLocalHands(input: AvatarRigInput): Record<Side, ControllerTransform | null> {
    const { scene } = this.vrm
    scene.updateWorldMatrix(true, false)
    scene.getWorldQuaternion(_sceneQuatInverse).invert()
    const convert = (side: Side, hand: ControllerTransform | null) => {
      if (!hand) return null
      const local = this.localHands[side]
      scene.worldToLocal(local.position.copy(hand.position))
      local.rotation.copy(hand.rotation).premultiply(_sceneQuatInverse)
      local.isHandTracking = hand.isHandTracking
      return local
    }
    return { left: convert('left', input.leftHand), right: convert('right', input.rightHand) }
  }

  private updateBodyYaw(
    headYaw: number,
    isMoving: boolean,
    hands: Record<Side, ControllerTransform | null>,
    isSeated: boolean,
    delta: number,
  ): number {
    if (isSeated) return this.bodyYaw.update(0, null, true, delta)
    // 移動中は、手の向きに関係なく進む向き（頭の向き）へ体を向ける
    const target = resolveTargetBodyYaw(
      headYaw,
      hands.left?.position ?? null,
      hands.right?.position ?? null,
      isMoving ? 0 : this.bodyTurn.handWeight,
    )
    return this.bodyYaw.update(target, headYaw, isMoving, delta)
  }

  /**
   * 腰を、アバターの目がカメラの位置に来るところへ置く（回した背骨と体の分は、腰をずらして打ち消す）。
   * 下を向いたときは、床が見えるように体を後ろへ引いて腰を落とす（TorsoBendConfig の pullBack・kneeDrop）
   */
  private placeHips(
    skeleton: RigSkeleton,
    input: AvatarRigInput,
    headOffset: Vector3 | null,
    bend: TorsoBendConfig,
  ): void {
    const { hips, hipsRest, legLength } = skeleton
    // 頭の位置がまだ分からない間は、今ある場所に置いたままにする
    if (!headOffset) return
    if (eyeOffsetFromHips(skeleton, _hipsQuat, _eye)) _eye.sub(this.restEye)
    else _eye.set(0, 0, 0)

    const lookDown = computeTorsoBendProgress(_head.pitch, bend)
    _quat.setFromAxisAngle(Y_AXIS, _head.yaw)
    _pullBack.set(0, 0, -lookDown * bend.pullBack).applyQuaternion(_quat)

    // 背中を曲げた分で腰が立ち姿勢より上がると足が浮くので、上げるのは頭が実際に上がった分まで
    const lifted = Math.min(headOffset.y - _eye.y, Math.max(0, headOffset.y))
    hips.position.set(
      hipsRest.x + headOffset.x - _eye.x + _pullBack.x,
      input.seatedHipsHeight ??
        hipsRest.y + clampHipsDropY(lifted - lookDown * bend.kneeDrop, legLength),
      hipsRest.z + headOffset.z - _eye.z + _pullBack.z,
    )
  }

  private updateArm(
    skeleton: RigSkeleton,
    side: Side,
    hand: ControllerTransform | null,
    delta: number,
  ): void {
    const solver = this.arms[side]
    const bones = skeleton.arms[side]
    if (!solver || !bones) return
    // 腕の付け根の親（ふつうは upperChest か chest）の位置と向きを、腰からたどる
    const parent = (bones.shoulder ?? bones.upperArm).parent
    _pos.copy(skeleton.hips.position)
    _quat.copy(skeleton.hips.quaternion)
    if (parent !== skeleton.hips) {
      for (const bone of skeleton.spineChain) {
        _pos.add(_up.copy(bone.position).applyQuaternion(_quat))
        _quat.multiply(bone.quaternion)
        if (bone === parent) break
      }
    }
    solver.update(_pos, _quat, hand, delta)
  }

  private updateLegs(
    skeleton: RigSkeleton,
    input: AvatarRigInput,
    headOffset: Vector3 | null,
    delta: number,
  ): void {
    // 足を置く場所は、「まっすぐ立ったときの腰」と実際の腰の間の真下にする。
    // 背中を曲げると頭は前・腰は後ろへ出るので、その間に足があると釣り合って見える
    _standingHips.copy(skeleton.hipsRest)
    if (headOffset) {
      _eye.copy(this.restEye).applyQuaternion(_hipsQuat).sub(this.restEye)
      _standingHips.x += headOffset.x - _eye.x
      _standingHips.z += headOffset.z - _eye.z
      _hipsPos.copy(skeleton.hips.position).setY(_standingHips.y)
      _standingHips.lerp(_hipsPos, FEET_FOLLOW_HIPS)
    }
    for (const side of SIDES) {
      const home = this.homeFeet[side]
      home.position
        .copy(skeleton.footRest[side])
        .sub(skeleton.hipsRest)
        .applyQuaternion(_hipsQuat)
        .add(_standingHips)
      home.rotation.copy(_hipsQuat)
    }
    if (input.isMoving) this.readWalkFeet(skeleton)
    const airborneFeet = input.isAirborne ? this.homeFeet : null
    this.footsteps.update(this.homeFeet, input.isMoving ? this.walkFeet : airborneFeet, delta)

    _hipsPos.copy(skeleton.hips.position)
    for (const side of SIDES) {
      const foot = this.footsteps.feet[side]
      // 膝は、体の向きと足の向きの間へ曲げる
      _forward.set(0, 0, 1).applyQuaternion(foot.rotation).setY(0)
      _kneeForward.set(0, 0, 1).applyQuaternion(_hipsQuat).add(_forward.normalize())
      this.legs[side]?.update(_hipsPos, _hipsQuat, foot.position, foot.rotation, _kneeForward)
    }
  }

  /** 歩きのクリップが書いた脚の回転から、腰が立っている高さにあるときの足の位置と向きを求める */
  private readWalkFeet(skeleton: RigSkeleton): void {
    for (const side of SIDES) {
      const bones = skeleton.legs[side]
      if (!bones) continue
      const { position, rotation } = this.walkFeet[side]
      position.copy(_standingHips)
      rotation.copy(_hipsQuat)
      for (const bone of [bones.upperLeg, bones.lowerLeg, bones.foot]) {
        position.add(_pos.copy(bone.position).applyQuaternion(rotation))
        rotation.multiply(bone.quaternion)
      }
    }
  }
}
