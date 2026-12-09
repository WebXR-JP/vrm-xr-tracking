import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { Object3D, Quaternion, Vector3 } from 'three'
import {
  clampHipsDropY,
  computeHeadOffsetFromRestPose,
  getAvatarRestBonePosition,
  getAvatarRestEyePosition,
  getAvatarRestHipsPosition,
  HEAD_CHANGE_THRESHOLD,
  isRapidPositionChange,
  measureLegLength,
  updateHipsFromHeadTracking,
} from '../tracking'
import { DEFAULT_LEG_LENGTH } from '../vrIK'
import { HEAD_TO_EYE_OFFSET } from '../xrOrigin'

function createMockBoneNode(position: Vector3 = new Vector3()): Object3D {
  const bone = new Object3D()
  bone.position.copy(position)
  bone.getWorldPosition = vi.fn((target: Vector3) => target.copy(position))
  bone.getWorldQuaternion = vi.fn((target: Quaternion) => target.identity())
  bone.updateMatrixWorld = vi.fn()
  return bone
}

function createMockVRM(
  options: { bones?: Record<string, Object3D | null>; normalizedRestPose?: VRMPose } = {},
): VRM {
  const { bones = {}, normalizedRestPose } = options

  const scene = new Object3D()
  scene.getWorldQuaternion = vi.fn((target: Quaternion) => target.identity())
  scene.getWorldPosition = vi.fn((target: Vector3) => target.set(0, 0, 0))

  const humanoid = {
    getNormalizedBoneNode: vi.fn((name: string) => bones[name] ?? null),
    resetNormalizedPose: vi.fn(),
    normalizedRestPose,
  } as unknown as VRMHumanoid

  return {
    scene,
    humanoid,
    update: vi.fn(),
  } as unknown as VRM
}

/** 実際の親子階層（scene -> hips -> spine -> head -> leftEye/rightEye）を持つテスト用 VRM を構築する */
function createHierarchicalVRM(options?: { withEyes?: boolean; hipsY?: number }) {
  const withEyes = options?.withEyes ?? true
  const hipsY = options?.hipsY ?? 0.9
  const scene = new Object3D()
  const hips = new Object3D()
  hips.position.set(0, hipsY, 0)
  const spine = new Object3D()
  spine.position.set(0, 0.25, 0)
  const head = new Object3D()
  head.position.set(0, 0.3, 0)

  scene.add(hips)
  hips.add(spine)
  spine.add(head)

  const bones: Record<string, Object3D> = { hips, spine, head }
  if (withEyes) {
    const leftEye = new Object3D()
    leftEye.position.set(0.03, 0.08, 0.08)
    const rightEye = new Object3D()
    rightEye.position.set(-0.03, 0.08, 0.08)
    head.add(leftEye)
    head.add(rightEye)
    bones.leftEye = leftEye
    bones.rightEye = rightEye
  }

  scene.updateMatrixWorld(true)

  // ADR: テスト対象のボーン階層のみを差し替えるため、必要なフィールドを持つ最小限のモックから VRMHumanoid/VRM へ型変換する
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
    normalizedRestPose: {
      hips: { position: [0, hipsY, 0] },
    } satisfies VRMPose,
  } as unknown as VRMHumanoid
  const vrm = { scene, humanoid } as unknown as VRM
  return { vrm, scene, hips, spine, head, bones }
}

describe('tracking', () => {
  describe('measureLegLength', () => {
    it('ボーンが存在しない場合はデフォルト値を返す', () => {
      const vrm = createMockVRM({ bones: {} })
      const result = measureLegLength(vrm)
      expect(result).toBe(DEFAULT_LEG_LENGTH)
    })

    it('一部のボーンがない場合はデフォルト値を返す', () => {
      const vrm = createMockVRM({
        bones: {
          leftUpperLeg: createMockBoneNode(new Vector3(0, 1, 0)),
          leftLowerLeg: null,
          leftFoot: null,
        },
      })
      const result = measureLegLength(vrm)
      expect(result).toBe(DEFAULT_LEG_LENGTH)
    })

    it('ボーンが存在する場合は正しい長さを計算する', () => {
      const upperLegPos = new Vector3(0, 1.0, 0)
      const lowerLegPos = new Vector3(0, 0.5, 0)
      const footPos = new Vector3(0, 0.1, 0)

      const vrm = createMockVRM({
        bones: {
          leftUpperLeg: createMockBoneNode(upperLegPos),
          leftLowerLeg: createMockBoneNode(lowerLegPos),
          leftFoot: createMockBoneNode(footPos),
        },
      })

      const result = measureLegLength(vrm)
      // upperLeg to lowerLeg: 0.5, lowerLeg to foot: 0.4
      expect(result).toBeCloseTo(0.9)
    })
  })

  describe('HEAD_CHANGE_THRESHOLD', () => {
    it('10cmのしきい値が設定されている', () => {
      expect(HEAD_CHANGE_THRESHOLD).toBe(0.1)
    })
  })

  describe('updateHipsFromHeadTracking', () => {
    it('relativeHeadChangeがnullの場合はスキップする', () => {
      const vrm = createMockVRM({
        bones: { hips: createMockBoneNode(new Vector3(0, 1, 0)) },
      })
      const hips = vrm.humanoid!.getNormalizedBoneNode('hips')!
      const originalY = hips.position.y

      updateHipsFromHeadTracking(vrm, null, new Vector3(0, 1, 0), false, 0.8)

      expect(hips.position.y).toBe(originalY)
    })

    it('initialHipsPosがnullの場合はスキップする', () => {
      const vrm = createMockVRM({
        bones: { hips: createMockBoneNode(new Vector3(0, 1, 0)) },
      })
      const hips = vrm.humanoid!.getNormalizedBoneNode('hips')!
      const originalY = hips.position.y

      updateHipsFromHeadTracking(vrm, new Vector3(0, -0.1, 0), null, false, 0.8)

      expect(hips.position.y).toBe(originalY)
    })

    it('isRapidMovementがtrueの場合はスキップする', () => {
      const vrm = createMockVRM({
        bones: { hips: createMockBoneNode(new Vector3(0, 1, 0)) },
      })
      const hips = vrm.humanoid!.getNormalizedBoneNode('hips')!
      const originalY = hips.position.y

      updateHipsFromHeadTracking(vrm, new Vector3(0, -0.1, 0), new Vector3(0, 1, 0), true, 0.8)

      expect(hips.position.y).toBe(originalY)
    })

    it('hipsボーンがない場合はスキップする', () => {
      const vrm = createMockVRM({ bones: {} })

      // エラーが起きないことを確認
      expect(() => {
        updateHipsFromHeadTracking(vrm, new Vector3(0, -0.1, 0), new Vector3(0, 1, 0), false, 0.8)
      }).not.toThrow()
    })

    it('hips位置が初期位置+相対移動量に更新される', () => {
      const hipsNode = createMockBoneNode(new Vector3(0, 1, 0))
      const vrm = createMockVRM({ bones: { hips: hipsNode } })
      const initialHipsPos = new Vector3(0, 1, 0)
      const relativeHead = new Vector3(0.1, -0.02, 0.05)

      updateHipsFromHeadTracking(vrm, relativeHead, initialHipsPos, false, 0.8)

      const hips = vrm.humanoid!.getNormalizedBoneNode('hips')!
      expect(hips.position.x).toBeCloseTo(0.1)
      expect(hips.position.y).toBeCloseTo(0.98)
      expect(hips.position.z).toBeCloseTo(0.05)
    })

    it('膝を曲げ始める遊び（KNEE_BEND_DEADZONE）を超えるhips下降では膝曲げが適用される', () => {
      const hipsNode = createMockBoneNode(new Vector3(0, 1, 0))
      // 膝曲げに必要なボーンも用意
      const vrm = createMockVRM({
        bones: {
          hips: hipsNode,
          leftUpperLeg: createMockBoneNode(new Vector3(-0.1, 0.9, 0)),
          rightUpperLeg: createMockBoneNode(new Vector3(0.1, 0.9, 0)),
          leftLowerLeg: createMockBoneNode(new Vector3(-0.1, 0.5, 0)),
          rightLowerLeg: createMockBoneNode(new Vector3(0.1, 0.5, 0)),
        },
      })
      const initialHipsPos = new Vector3(0, 1, 0)
      // Y方向に-0.1m移動 → hipsDropAmount = 0.1 > KNEE_BEND_DEADZONE(0.03)
      const relativeHead = new Vector3(0, -0.1, 0)

      updateHipsFromHeadTracking(vrm, relativeHead, initialHipsPos, false, 0.8)

      const hips = vrm.humanoid!.getNormalizedBoneNode('hips')!
      expect(hips.position.y).toBeCloseTo(0.9)
      const leftUpperLeg = vrm.humanoid!.getNormalizedBoneNode('leftUpperLeg')!
      expect(leftUpperLeg.rotation.x).toBeLessThan(0)
    })

    it('遊び以下のhips下降では脚に触らない（脚のアニメーションを上書きしない）', () => {
      const hipsNode = createMockBoneNode(new Vector3(0, 1, 0))
      const leftUpperLeg = createMockBoneNode(new Vector3(-0.1, 0.9, 0))
      const leftLowerLeg = createMockBoneNode(new Vector3(-0.1, 0.5, 0))
      // アニメーションで曲げた値が残っている
      leftUpperLeg.rotation.x = -0.3
      leftLowerLeg.rotation.x = 0.6
      const vrm = createMockVRM({ bones: { hips: hipsNode, leftUpperLeg, leftLowerLeg } })
      const initialHipsPos = new Vector3(0, 1, 0)
      // Y方向に-0.02m移動 → hipsDropAmount = 0.02 < KNEE_BEND_DEADZONE(0.03)
      const relativeHead = new Vector3(0, -0.02, 0)

      updateHipsFromHeadTracking(vrm, relativeHead, initialHipsPos, false, 0.8)

      const hips = vrm.humanoid!.getNormalizedBoneNode('hips')!
      // 位置は更新されるが膝曲げは適用されない
      expect(hips.position.y).toBeCloseTo(0.98)
      expect(leftUpperLeg.rotation.x).toBe(-0.3)
      expect(leftLowerLeg.rotation.x).toBe(0.6)
    })

    describe('膝を曲げたあと遊び以下に戻る', () => {
      function createLegVRM() {
        const bones = {
          hips: createMockBoneNode(new Vector3(0, 1, 0)),
          leftUpperLeg: createMockBoneNode(new Vector3(-0.1, 0.9, 0)),
          rightUpperLeg: createMockBoneNode(new Vector3(0.1, 0.9, 0)),
          leftLowerLeg: createMockBoneNode(new Vector3(-0.1, 0.5, 0)),
          rightLowerLeg: createMockBoneNode(new Vector3(0.1, 0.5, 0)),
        }
        return { vrm: createMockVRM({ bones }), bones }
      }
      const initialHipsPos = new Vector3(0, 1, 0)
      // hipsDropAmount = 0.2 > KNEE_BEND_DEADZONE
      const crouch = new Vector3(0, -0.2, 0)
      // hipsDropAmount = 0.01 < KNEE_BEND_DEADZONE
      const standing = new Vector3(0, -0.01, 0)

      it('脚が 0 に戻る', () => {
        const { vrm, bones } = createLegVRM()
        updateHipsFromHeadTracking(vrm, crouch, initialHipsPos, false, 0.8)
        expect(bones.leftUpperLeg.rotation.x).toBeLessThan(0)
        expect(bones.rightLowerLeg.rotation.x).toBeGreaterThan(0)

        updateHipsFromHeadTracking(vrm, standing, initialHipsPos, false, 0.8)

        expect(bones.leftUpperLeg.rotation.x).toBeCloseTo(0)
        expect(bones.leftLowerLeg.rotation.x).toBeCloseTo(0)
        expect(bones.rightUpperLeg.rotation.x).toBeCloseTo(0)
        expect(bones.rightLowerLeg.rotation.x).toBeCloseTo(0)
      })

      it('戻したあとの次のフレームでは脚に触らない（アニメーションの値が残る）', () => {
        const { vrm, bones } = createLegVRM()
        updateHipsFromHeadTracking(vrm, crouch, initialHipsPos, false, 0.8)
        updateHipsFromHeadTracking(vrm, standing, initialHipsPos, false, 0.8)

        // アニメーションが脚を書く
        bones.leftUpperLeg.rotation.x = -0.3
        bones.leftLowerLeg.rotation.x = 0.6
        updateHipsFromHeadTracking(vrm, standing, initialHipsPos, false, 0.8)

        expect(bones.leftUpperLeg.rotation.x).toBe(-0.3)
        expect(bones.leftLowerLeg.rotation.x).toBe(0.6)
      })
    })
  })

  describe('isRapidPositionChange', () => {
    it('prevPosがnullの場合はfalseを返す', () => {
      const currentPos = new Vector3(1, 0, 0)

      const result = isRapidPositionChange(currentPos, null)

      expect(result).toBe(false)
    })

    it('移動量がしきい値以下の場合はfalseを返す', () => {
      const currentPos = new Vector3(0.05, 0, 0) // 5cm移動
      const prevPos = new Vector3(0, 0, 0)

      const result = isRapidPositionChange(currentPos, prevPos)

      expect(result).toBe(false)
    })

    it('移動量がしきい値を超える場合はtrueを返す', () => {
      const currentPos = new Vector3(0.2, 0, 0) // 20cm移動（テレポート相当）
      const prevPos = new Vector3(0, 0, 0)

      const result = isRapidPositionChange(currentPos, prevPos)

      expect(result).toBe(true)
    })

    it('ちょうどしきい値の場合はfalseを返す', () => {
      const currentPos = new Vector3(0.1, 0, 0) // ちょうど10cm
      const prevPos = new Vector3(0, 0, 0)

      const result = isRapidPositionChange(currentPos, prevPos)

      expect(result).toBe(false)
    })

    it('カスタムしきい値を使用できる', () => {
      const currentPos = new Vector3(0.05, 0, 0)
      const prevPos = new Vector3(0, 0, 0)

      // しきい値0.1だと5cmは範囲内
      expect(isRapidPositionChange(currentPos, prevPos, 0.1)).toBe(false)
      // しきい値0.03だと5cmは範囲外
      expect(isRapidPositionChange(currentPos, prevPos, 0.03)).toBe(true)
    })

    it('3D空間での距離を正しく計算する', () => {
      const currentPos = new Vector3(0.06, 0.06, 0.06) // sqrt(0.06^2 * 3) ≈ 0.1039
      const prevPos = new Vector3(0, 0, 0)

      const result = isRapidPositionChange(currentPos, prevPos)

      expect(result).toBe(true) // 0.1039 > 0.1
    })
  })

  describe('getAvatarRestHipsPosition / getAvatarRestEyePosition / computeHeadOffsetFromRestPose', () => {
    it('normalizedRestPose がある場合はしゃがみで hips.position が動いた後も基本姿勢の hips 位置を返す', () => {
      const { vrm, hips } = createHierarchicalVRM({ hipsY: 0.92 })
      hips.position.set(0.1, 0.55, -0.2)

      const restHips = getAvatarRestHipsPosition(vrm)

      expect(restHips).not.toBeNull()
      expect(restHips!.x).toBeCloseTo(0)
      expect(restHips!.y).toBeCloseTo(0.92)
      expect(restHips!.z).toBeCloseTo(0)
    })

    it('normalizedRestPose が無い場合は現在の hips.position にフォールバックし、hips 不在で null を返す', () => {
      const vrmWithHips = createMockVRM({
        bones: { hips: createMockBoneNode(new Vector3(0.05, 0.88, -0.02)) },
      })
      const restHips = getAvatarRestHipsPosition(vrmWithHips)
      expect(restHips?.x).toBeCloseTo(0.05)
      expect(restHips?.y).toBeCloseTo(0.88)
      expect(restHips?.z).toBeCloseTo(-0.02)

      const vrmWithoutHips = createMockVRM({ bones: {} })
      expect(getAvatarRestHipsPosition(vrmWithoutHips)).toBeNull()
    })

    it('leftEye と rightEye の中点から基本姿勢の目位置を算出し、ボーンの回転やしゃがみ・scene 変換に影響されない', () => {
      const { vrm, scene, hips, spine, head } = createHierarchicalVRM({
        withEyes: true,
        hipsY: 0.9,
      })
      // しゃがみ・前傾・scene 回転と平行移動・スケールを加えた状態にする
      hips.position.set(0.2, 0.6, -0.1)
      spine.rotation.x = 0.5
      head.rotation.y = 0.7
      scene.position.set(3, 0, -2)
      scene.rotation.y = Math.PI
      scene.scale.setScalar(2)
      scene.updateMatrixWorld(true)

      const eye = getAvatarRestEyePosition(vrm)

      expect(eye).not.toBeNull()
      // 0.9 (hips) + 0.25 (spine) + 0.3 (head) + 0.08 (eye.y) = 1.53, z = 0.08, x = 0 (左右中点)
      expect(eye!.x).toBeCloseTo(0)
      expect(eye!.y).toBeCloseTo(1.53)
      expect(eye!.z).toBeCloseTo(0.08)
    })

    it('目ボーンが無い場合は head + HEAD_TO_EYE_OFFSET で基本姿勢の目位置を算出し、目も頭も無い場合は null を返す', () => {
      const { vrm } = createHierarchicalVRM({ withEyes: false, hipsY: 0.85 })
      const eye = getAvatarRestEyePosition(vrm)
      expect(eye?.y).toBeCloseTo(0.85 + 0.25 + 0.3 + HEAD_TO_EYE_OFFSET)

      const emptyVrm = createMockVRM({ bones: {} })
      expect(getAvatarRestEyePosition(emptyVrm)).toBeNull()
    })

    it('computeHeadOffsetFromRestPose は vrm.scene が 180° 回転・平行移動している状態でも正しいローカル移動量を返す', () => {
      const { vrm, scene } = createHierarchicalVRM({ withEyes: true, hipsY: 0.9 })
      scene.position.set(1, 0, -2)
      scene.rotation.y = Math.PI
      scene.updateMatrixWorld(true)

      // scene ローカルの基本目位置は (0, 1.53, 0.08)。180° 回転・平行移動 (1,0,-2) 後の直立目ワールド位置は (1, 1.53, -2.08)。
      // そこからワールドで +X 0.05、下に 0.20、前方(-Z)に 0.10 動いたカメラ位置 (1.05, 1.33, -2.18) を渡す。
      // scene ローカルでは +Z が前、+X が左なので Δx = -0.05, Δy = -0.20, Δz = +0.10 になる。
      const cameraWorld = new Vector3(1.05, 1.33, -2.18)
      const offset = computeHeadOffsetFromRestPose(vrm, cameraWorld)

      expect(offset).not.toBeNull()
      expect(offset!.x).toBeCloseTo(-0.05)
      expect(offset!.y).toBeCloseTo(-0.2)
      expect(offset!.z).toBeCloseTo(0.1)

      const emptyVrm = createMockVRM({ bones: {} })
      expect(computeHeadOffsetFromRestPose(emptyVrm, cameraWorld)).toBeNull()
    })
  })

  describe('getAvatarRestBonePosition', () => {
    it('基本姿勢での指定ボーン位置を返し、ボーン回転・しゃがみ・scene 変換に影響されない', () => {
      const { vrm, scene, hips, spine, head } = createHierarchicalVRM({
        withEyes: false,
        hipsY: 0.9,
      })
      const leftFoot = new Object3D()
      leftFoot.position.set(0.1, -0.85, 0)
      hips.add(leftFoot)
      // createHierarchicalVRM の getNormalizedBoneNode から leftFoot を返せるようテスト対象用モックを構築
      const origGetBone = vrm.humanoid.getNormalizedBoneNode.bind(vrm.humanoid)
      vrm.humanoid.getNormalizedBoneNode = (name) =>
        name === 'leftFoot' ? leftFoot : origGetBone(name)

      // しゃがみ・回転・scene 変換を加えた状態にする
      hips.position.set(0.25, 0.55, -0.15)
      hips.rotation.y = 0.6
      spine.rotation.x = 0.4
      head.rotation.z = 0.3
      scene.position.set(2, 0, -3)
      scene.rotation.y = Math.PI
      scene.scale.setScalar(1.5)
      scene.updateMatrixWorld(true)

      const headPos = getAvatarRestBonePosition(vrm, 'head')
      expect(headPos).not.toBeNull()
      expect(headPos!.x).toBeCloseTo(0)
      expect(headPos!.y).toBeCloseTo(0.9 + 0.25 + 0.3)
      expect(headPos!.z).toBeCloseTo(0)

      const footPos = getAvatarRestBonePosition(vrm, 'leftFoot')
      expect(footPos).not.toBeNull()
      expect(footPos!.x).toBeCloseTo(0.1)
      expect(footPos!.y).toBeCloseTo(0.05)
      expect(footPos!.z).toBeCloseTo(0)
    })

    it('対象ボーンが存在しない場合は null を返す', () => {
      const { vrm } = createHierarchicalVRM({ withEyes: false })
      expect(getAvatarRestBonePosition(vrm, 'chest')).toBeNull()
    })
  })
})

describe('clampHipsDropY', () => {
  it('脚の長さの 85% までは頭の変化をそのまま使う', () => {
    expect(clampHipsDropY(-0.3, 0.8)).toBeCloseTo(-0.3)
    expect(clampHipsDropY(0.05, 0.8)).toBeCloseTo(0.05)
  })

  it('それより下へは下げない（腰が床を突き抜けない）', () => {
    expect(clampHipsDropY(-1.1, 0.8)).toBeCloseTo(-0.68)
  })
})
