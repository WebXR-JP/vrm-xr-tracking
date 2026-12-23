import { Quaternion as Quat, type Quaternion, Vector3 } from 'three'
import { rotationBetweenFrames, solveMiddleJoint } from './math.js'
import type { LegBones } from './skeleton.js'

/**
 * 脚を縮め始めるなめらかさ（m）。脚がまっすぐに近いと、腰が 1mm 下がるだけで膝が何度も曲がり、
 * 頭の小さな揺れで膝が震える。縮める量を x → x(1 − exp(−(x / k)²)) にして、ごく小さい間はほとんど曲げない。
 * その分、足は最大 1.5cm ほど床へ沈む。深くしゃがむと沈みは無くなる
 */
const KNEE_SOFTNESS = 0.04
const MAX_STRETCH = 0.9995

/** 脚を縮める量をなめらかにする（基本姿勢より縮めたい量 → 実際に縮める量） */
export function softenLegShortening(shorten: number): number {
  if (shorten <= 0) return 0
  const x = shorten / KNEE_SOFTNESS
  return shorten * (1 - Math.exp(-x * x))
}

const FORWARD = new Vector3(0, 0, 1)
const _hipJoint = new Vector3()
const _toFoot = new Vector3()
const _knee = new Vector3()
const _shin = new Vector3()
const _upperQuat = new Quat()
const _lowerQuat = new Quat()

/** 片脚を、足首が目標の位置と向きになるように解く。座標はすべて vrm.scene のローカル */
export class LegSolver {
  private readonly upperLength: number
  private readonly lowerLength: number
  private readonly upperDirection: Vector3
  private readonly lowerDirection: Vector3
  private readonly restDistance: number

  constructor(private readonly bones: LegBones) {
    this.upperLength = bones.lowerLeg.position.length()
    this.lowerLength = bones.foot.position.length()
    this.upperDirection = bones.lowerLeg.position.clone().normalize()
    this.lowerDirection = bones.foot.position.clone().normalize()
    this.restDistance = bones.lowerLeg.position.clone().add(bones.foot.position).length()
  }

  /**
   * @param kneeForward 膝を曲げる向き（水平）
   */
  update(
    hipsPos: Vector3,
    hipsQuat: Quaternion,
    footPos: Vector3,
    footQuat: Quaternion,
    kneeForward: Vector3,
  ): void {
    const { bones } = this
    const length = this.upperLength + this.lowerLength
    _hipJoint.copy(bones.upperLeg.position).applyQuaternion(hipsQuat).add(hipsPos)
    _toFoot.copy(footPos).sub(_hipJoint)
    const distance = _toFoot.length()
    if (distance < 1e-6) return
    const shorten = this.restDistance - distance
    const softened = shorten > 0 ? this.restDistance - softenLegShortening(shorten) : distance
    const minimum = Math.abs(this.upperLength - this.lowerLength) + length * 0.05
    _toFoot.setLength(Math.min(Math.max(softened, minimum), length * MAX_STRETCH))

    solveMiddleJoint(_toFoot, kneeForward, this.upperLength, this.lowerLength, _knee)
    _shin.copy(_toFoot).sub(_knee)
    rotationBetweenFrames(this.upperDirection, FORWARD, _knee, kneeForward, _upperQuat)
    rotationBetweenFrames(this.lowerDirection, FORWARD, _shin, kneeForward, _lowerQuat)

    bones.upperLeg.quaternion.copy(hipsQuat).invert().multiply(_upperQuat)
    bones.lowerLeg.quaternion.copy(_upperQuat).invert().multiply(_lowerQuat)
    bones.foot.quaternion.copy(_lowerQuat).invert().multiply(footQuat)
  }
}
