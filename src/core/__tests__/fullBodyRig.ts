import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { Object3D, Vector3 } from 'three'

export interface FbtRig {
  readonly vrm: VRM
  readonly scene: Object3D
  readonly bones: Record<string, Object3D>
  /** VRM 1.0 基本姿勢での各ボーンのローカル位置 */
  readonly restVrmPositions: Record<string, Vector3>
}

/**
 * 11 点 FBT の全対象ボーンを含む VRM 1.0 モックを構築する。
 * VRM 1.0 の正規化規約に合わせ、前 `+Z`・左 `+X`・上 `+Y`・足元 `y = 0` とする。
 */
export function createFullBodyVRM(options?: {
  withChest?: boolean
  withUpperChest?: boolean
}): FbtRig {
  const withChest = options?.withChest ?? true
  const withUpperChest = options?.withUpperChest ?? false

  const scene = new Object3D()
  const bones: Record<string, Object3D> = {}

  const addBone = (name: string, parent: Object3D, x: number, y: number, z: number): Object3D => {
    const node = new Object3D()
    node.position.set(x, y, z)
    parent.add(node)
    bones[name] = node
    return node
  }

  const hips = addBone('hips', scene, 0, 0.9, 0)
  const spine = addBone('spine', hips, 0, 0.15, 0)
  const torsoParent = withChest ? addBone('chest', spine, 0, 0.18, 0) : spine
  const upperTorso = withUpperChest ? addBone('upperChest', torsoParent, 0, 0.12, 0) : torsoParent
  const head = addBone('head', upperTorso, 0, withUpperChest ? 0.2 : 0.32, 0)
  addBone('leftEye', head, 0.03, 0.06, 0.08)
  addBone('rightEye', head, -0.03, 0.06, 0.08)

  const leftUpperArm = addBone('leftUpperArm', upperTorso, 0.18, 0.12, 0)
  const leftLowerArm = addBone('leftLowerArm', leftUpperArm, 0.26, 0, 0)
  addBone('leftHand', leftLowerArm, 0.24, 0, 0)

  const rightUpperArm = addBone('rightUpperArm', upperTorso, -0.18, 0.12, 0)
  const rightLowerArm = addBone('rightLowerArm', rightUpperArm, -0.26, 0, 0)
  addBone('rightHand', rightLowerArm, -0.24, 0, 0)

  const leftUpperLeg = addBone('leftUpperLeg', hips, 0.1, -0.05, 0)
  const leftLowerLeg = addBone('leftLowerLeg', leftUpperLeg, 0, -0.4, 0)
  addBone('leftFoot', leftLowerLeg, 0, -0.4, 0)

  const rightUpperLeg = addBone('rightUpperLeg', hips, -0.1, -0.05, 0)
  const rightLowerLeg = addBone('rightLowerLeg', rightUpperLeg, 0, -0.4, 0)
  addBone('rightFoot', rightLowerLeg, 0, -0.4, 0)

  scene.updateMatrixWorld(true)

  const restVrmPositions: Record<string, Vector3> = {}
  for (const [name, bone] of Object.entries(bones)) {
    restVrmPositions[name] = bone.getWorldPosition(new Vector3())
  }

  const normalizedRestPose: VRMPose = {
    hips: { position: [0, 0.9, 0] },
  }
  // ADR: テスト対象のボーン階層のみを差し替えるため、最小限の VRMHumanoid/VRM モックから型変換する
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
    normalizedRestPose,
  } as unknown as VRMHumanoid

  const vrm = { scene, humanoid } as unknown as VRM
  return { vrm, scene, bones, restVrmPositions }
}
