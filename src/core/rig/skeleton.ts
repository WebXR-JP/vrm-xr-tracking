import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'
import { type Object3D, Vector3 } from 'three'
import { DEFAULT_LEG_LENGTH } from '../vrIK.js'

export type Side = 'left' | 'right'
export const SIDES: readonly Side[] = ['left', 'right']

export interface ArmBones {
  /** 鎖骨。無いアバターもある */
  shoulder: Object3D | null
  upperArm: Object3D
  lowerArm: Object3D
  hand: Object3D
  middleProximal: Object3D | null
}

export interface LegBones {
  upperLeg: Object3D
  lowerLeg: Object3D
  foot: Object3D
}

/** 動かす骨と、基本姿勢で測った値（どれも vrm.scene のローカル） */
export interface RigSkeleton {
  hips: Object3D
  hipsRest: Vector3
  /** hips から頭まで、ある骨だけを根元から順に */
  spineChain: Object3D[]
  spine: Object3D | null
  chest: Object3D | null
  upperChest: Object3D | null
  neck: Object3D | null
  head: Object3D | null
  leftEye: Object3D | null
  rightEye: Object3D | null
  arms: Record<Side, ArmBones | null>
  legs: Record<Side, LegBones | null>
  /** 基本姿勢の足首の位置 */
  footRest: Record<Side, Vector3>
  legLength: number
}

/**
 * VRM の正規化ボーンから、動かす骨を集める。hips が無ければ null
 *
 * 正規化ボーンは基本姿勢の回転が単位で、hips 以外の position は動かないので、
 * 骨の長さはいつ測っても基本姿勢の値になる
 */
export function readSkeleton(vrm: VRM): RigSkeleton | null {
  const bone = (name: VRMHumanBoneName): Object3D | null =>
    vrm.humanoid?.getNormalizedBoneNode(name) ?? null

  const hips = bone('hips')
  if (!hips) return null
  const restHips = vrm.humanoid.normalizedRestPose?.hips?.position
  const hipsRest = restHips ? new Vector3().fromArray(restHips) : hips.position.clone()

  const spine = bone('spine')
  const chest = bone('chest')
  const upperChest = bone('upperChest')
  const neck = bone('neck')
  const head = bone('head')

  const arm = (side: Side): ArmBones | null => {
    const upperArm = bone(`${side}UpperArm`)
    const lowerArm = bone(`${side}LowerArm`)
    const hand = bone(`${side}Hand`)
    if (!upperArm || !lowerArm || !hand) return null
    return {
      shoulder: bone(`${side}Shoulder`),
      upperArm,
      lowerArm,
      hand,
      middleProximal: bone(`${side}MiddleProximal`),
    }
  }
  const leg = (side: Side): LegBones | null => {
    const upperLeg = bone(`${side}UpperLeg`)
    const lowerLeg = bone(`${side}LowerLeg`)
    const foot = bone(`${side}Foot`)
    return upperLeg && lowerLeg && foot ? { upperLeg, lowerLeg, foot } : null
  }
  const legs = { left: leg('left'), right: leg('right') }
  const footRest = (side: Side): Vector3 => {
    const bones = legs[side]
    const out = hipsRest.clone()
    if (!bones) return out
    return out.add(bones.upperLeg.position).add(bones.lowerLeg.position).add(bones.foot.position)
  }
  const measured = legs.left ?? legs.right

  return {
    hips,
    hipsRest,
    spineChain: [spine, chest, upperChest, neck, head].filter((b): b is Object3D => b !== null),
    spine,
    chest,
    upperChest,
    neck,
    head,
    leftEye: bone('leftEye'),
    rightEye: bone('rightEye'),
    arms: { left: arm('left'), right: arm('right') },
    legs,
    footRest: { left: footRest('left'), right: footRest('right') },
    legLength: measured
      ? measured.lowerLeg.position.length() + measured.foot.position.length()
      : DEFAULT_LEG_LENGTH,
  }
}
