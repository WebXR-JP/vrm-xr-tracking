import type { VRM } from '@pixiv/three-vrm'
import { Object3D, Vector3 } from 'three'

type BoneSpec = readonly [name: string, parent: string | null, x: number, y: number, z: number]

const side = (name: 'left' | 'right', s: number): BoneSpec[] => [
  [`${name}Eye`, 'head', 0.03 * s, 0.06, 0.08],
  [`${name}Shoulder`, 'upperChest', 0.02 * s, 0.1, 0],
  [`${name}UpperArm`, `${name}Shoulder`, 0.1 * s, 0, 0],
  [`${name}LowerArm`, `${name}UpperArm`, 0.24 * s, 0, 0],
  [`${name}Hand`, `${name}LowerArm`, 0.22 * s, 0, 0],
  [`${name}MiddleProximal`, `${name}Hand`, 0.08 * s, 0, 0],
  [`${name}UpperLeg`, 'hips', 0.08 * s, -0.04, 0],
  [`${name}LowerLeg`, `${name}UpperLeg`, 0, -0.4, 0.005],
  [`${name}Foot`, `${name}LowerLeg`, 0, -0.4, -0.02],
]

const BONES: readonly BoneSpec[] = [
  ['hips', null, 0, 0.92, 0],
  ['spine', 'hips', 0, 0.06, 0],
  ['chest', 'spine', 0, 0.12, 0],
  ['upperChest', 'chest', 0, 0.12, 0],
  ['neck', 'upperChest', 0, 0.12, -0.01],
  ['head', 'neck', 0, 0.08, 0.01],
  ...side('left', 1),
  ...side('right', -1),
]

/** 本物の Object3D を組んだ VRM 1.0 風の骨格（アバターは +Z を向く）。omit した骨の子は、一つ上の骨へつなぐ */
export function createTestVRM(omit: readonly string[] = []) {
  const scene = new Object3D()
  const bones = new Map<string, Object3D>()
  const parents = new Map(BONES.map(([name, parent]) => [name, parent]))
  for (const [name, parent, x, y, z] of BONES) {
    if (omit.includes(name)) continue
    const bone = new Object3D()
    bone.name = name
    bone.position.set(x, y, z)
    let owner = parent
    while (owner && omit.includes(owner)) owner = parents.get(owner) ?? null
    const target = owner ? bones.get(owner) : scene
    target?.add(bone)
    bones.set(name, bone)
  }
  const get = (name: string): Object3D => {
    const bone = bones.get(name)
    if (!bone) throw new Error(`no bone: ${name}`)
    return bone
  }
  const vrm = {
    scene,
    humanoid: {
      normalizedRestPose: { hips: { position: [0, 0.92, 0] } },
      getNormalizedBoneNode: (name: string) => bones.get(name) ?? null,
    },
  } as unknown as VRM
  const worldPos = (name: string) => {
    scene.updateMatrixWorld(true)
    return get(name).getWorldPosition(new Vector3())
  }
  return { vrm, scene, get, worldPos }
}
