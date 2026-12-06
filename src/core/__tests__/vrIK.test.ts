import type { VRM, VRMHumanoid } from '@pixiv/three-vrm'
import { Euler, Object3D, Quaternion, Vector3 } from 'three'
import {
  applyKneeBend,
  applyUpperBodyRotation,
  applyWorldRotationToBone,
  computeGravityBasedPoleVector,
  DEFAULT_LEG_LENGTH,
  KNEE_BEND_DEADZONE,
  KNEE_BEND_SOFTNESS,
  LEG_BONE_PATTERNS,
  ROTATION_DISTRIBUTION,
  VRM_FACING_OFFSET,
} from '../vrIK'

describe('vrIK', () => {
  describe('定数', () => {
    describe('ROTATION_DISTRIBUTION', () => {
      it('spine, chest, headの合計が1.0になる', () => {
        const total =
          ROTATION_DISTRIBUTION.spine + ROTATION_DISTRIBUTION.chest + ROTATION_DISTRIBUTION.head
        expect(total).toBeCloseTo(1.0)
      })

      it('各部位に正の値が設定されている', () => {
        expect(ROTATION_DISTRIBUTION.spine).toBeGreaterThan(0)
        expect(ROTATION_DISTRIBUTION.chest).toBeGreaterThan(0)
        expect(ROTATION_DISTRIBUTION.head).toBeGreaterThan(0)
      })

      it('headが最も大きい比率を持つ', () => {
        expect(ROTATION_DISTRIBUTION.head).toBeGreaterThan(ROTATION_DISTRIBUTION.chest)
        expect(ROTATION_DISTRIBUTION.chest).toBeGreaterThan(ROTATION_DISTRIBUTION.spine)
      })
    })

    describe('DEFAULT_LEG_LENGTH', () => {
      it('妥当な足の長さが設定されている（0.5m〜1.2m）', () => {
        expect(DEFAULT_LEG_LENGTH).toBeGreaterThanOrEqual(0.5)
        expect(DEFAULT_LEG_LENGTH).toBeLessThanOrEqual(1.2)
      })
    })

    describe('LEG_BONE_PATTERNS', () => {
      it('足のボーンパターンが含まれている', () => {
        // 部分一致でフィルタリングするため、左右を区別しない汎用パターン
        expect(LEG_BONE_PATTERNS).toContain('UpperLeg')
        expect(LEG_BONE_PATTERNS).toContain('LowerLeg')
        expect(LEG_BONE_PATTERNS).toContain('Foot')
        expect(LEG_BONE_PATTERNS).toContain('ToeBase')
      })

      it('4つのボーンパターンが定義されている', () => {
        expect(LEG_BONE_PATTERNS).toHaveLength(4)
      })

      it('VRM 1.0 の正規化ボーンのトラック名にマッチする', () => {
        const tracks = [
          'Normalized_J_Bip_L_UpperLeg.quaternion',
          'Normalized_J_Bip_L_LowerLeg.quaternion',
          'Normalized_J_Bip_L_Foot.quaternion',
          'Normalized_J_Bip_L_ToeBase.quaternion',
          'Normalized_J_Bip_R_UpperLeg.quaternion',
          'Normalized_J_Bip_R_LowerLeg.quaternion',
          'Normalized_J_Bip_R_Foot.quaternion',
          'Normalized_J_Bip_R_ToeBase.quaternion',
        ]

        tracks.forEach((track) => {
          const matches = LEG_BONE_PATTERNS.some((pattern) => track.includes(pattern))
          expect(matches).toBe(true)
        })
      })

      it('腕のボーンにはマッチしない', () => {
        const armTracks = [
          'Normalized_J_Bip_L_UpperArm.quaternion',
          'Normalized_J_Bip_R_LowerArm.quaternion',
        ]

        armTracks.forEach((track) => {
          const matches = LEG_BONE_PATTERNS.some((pattern) => track.includes(pattern))
          expect(matches).toBe(false)
        })
      })
    })
  })

  describe('computeGravityBasedPoleVector', () => {
    const identityQuat = new Quaternion()

    describe('基本的な動作', () => {
      it('正規化されたベクトルを返す', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0.5, 1.0, 0)
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)

        expect(result.length()).toBeCloseTo(1.0)
      })

      it('ターゲット方向に垂直なベクトルを返す', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0.5, 1.0, 0)
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)

        const targetDir = targetPos.clone().sub(shoulderPos).normalize()
        const dotProduct = result.dot(targetDir)

        // ターゲット方向に垂直（内積が0に近い）
        expect(Math.abs(dotProduct)).toBeLessThan(0.01)
      })
    })

    describe('左腕と右腕の違い', () => {
      // VRM 1.0 はアバターが +Z を向くので、左腕は +X 側・右腕は -X 側
      it('左腕の場合、肘が外側（+X方向）を向く傾向がある', () => {
        const shoulderPos = new Vector3(0.2, 1.5, 0)
        const targetPos = new Vector3(0.5, 1.0, 0.3)
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)

        expect(result.x).toBeGreaterThan(0)
      })

      it('右腕の場合、肘が外側（-X方向）を向く傾向がある', () => {
        const shoulderPos = new Vector3(-0.2, 1.5, 0)
        const targetPos = new Vector3(-0.5, 1.0, 0.3)
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, false, identityQuat)

        expect(result.x).toBeLessThan(0)
      })

      it('左腕と右腕でX方向の符号が逆になる', () => {
        const leftShoulderPos = new Vector3(-0.2, 1.5, 0)
        const leftTargetPos = new Vector3(-0.5, 1.2, -0.3)
        const leftResult = computeGravityBasedPoleVector(
          leftShoulderPos,
          leftTargetPos,
          true,
          identityQuat,
        )

        const rightShoulderPos = new Vector3(0.2, 1.5, 0)
        const rightTargetPos = new Vector3(0.5, 1.2, -0.3)
        const rightResult = computeGravityBasedPoleVector(
          rightShoulderPos,
          rightTargetPos,
          false,
          identityQuat,
        )

        // 左腕と右腕でX成分の符号が逆
        expect(Math.sign(leftResult.x)).not.toBe(Math.sign(rightResult.x))
      })
    })

    describe('シーン回転の影響', () => {
      it('シーンが90度Y軸回転した場合、ポールベクトルも回転する', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0.5, 1.0, 0)

        // 回転なし
        const resultNoRotation = computeGravityBasedPoleVector(
          shoulderPos,
          targetPos,
          false,
          identityQuat,
        )

        // 90度Y軸回転
        const rotatedQuat = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
        const resultRotated = computeGravityBasedPoleVector(
          shoulderPos,
          targetPos,
          false,
          rotatedQuat,
        )

        // 回転後は異なるベクトルになる
        const distance = resultNoRotation.distanceTo(resultRotated)
        expect(distance).toBeGreaterThan(0.1)
      })
    })

    describe('エッジケース', () => {
      it('肩とターゲットが同じ位置でもクラッシュしない', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0, 1.5, 0)

        expect(() => {
          computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)
        }).not.toThrow()
      })

      it('ターゲットが真下の場合でも正規化されたベクトルを返す', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0, 0.5, 0)
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)

        expect(result.length()).toBeCloseTo(1.0)
      })

      it('ターゲットが真上の場合でも正規化されたベクトルを返す', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0, 2.5, 0)
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)

        expect(result.length()).toBeCloseTo(1.0)
      })
    })

    describe('腕を前に伸ばした場合', () => {
      it('肘が下を向く（重力方向）', () => {
        const shoulderPos = new Vector3(0, 1.5, 0)
        const targetPos = new Vector3(0, 1.5, -0.6) // 前方向
        const result = computeGravityBasedPoleVector(shoulderPos, targetPos, true, identityQuat)

        // Y成分が負（下向き）であることを確認
        expect(result.y).toBeLessThan(0)
      })
    })
  })

  describe('VRM_FACING_OFFSET と applyWorldRotationToBone', () => {
    it('VRM_FACING_OFFSET は Y 軸回りに 180° 回転する単位クォータニオン', () => {
      expect(VRM_FACING_OFFSET.length()).toBeCloseTo(1)
      const forward = new Vector3(0, 0, 1).applyQuaternion(VRM_FACING_OFFSET)
      expect(forward.z).toBeCloseTo(-1)
    })

    it('親ボーンの回転を打ち消して目的のワールド回転を適用する', () => {
      const parent = new Object3D()
      parent.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 3)
      const child = new Object3D()
      parent.add(child)
      parent.updateMatrixWorld(true)

      const targetWorld = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 4)
      applyWorldRotationToBone(child, targetWorld)
      child.updateMatrixWorld(true)

      const actualWorld = child.getWorldQuaternion(new Quaternion())
      expect(actualWorld.angleTo(targetWorld)).toBeCloseTo(0)
    })
  })

  describe('applyKneeBend', () => {
    // 足ボーンのモックを作成するヘルパー関数
    function createMockLegBones() {
      const leftUpperLeg = new Object3D()
      const leftLowerLeg = new Object3D()
      const rightUpperLeg = new Object3D()
      const rightLowerLeg = new Object3D()
      return { leftUpperLeg, leftLowerLeg, rightUpperLeg, rightLowerLeg }
    }

    // ボーン付きVRMモックを作成するヘルパー関数
    function createMockVRMWithBones() {
      const bones = createMockLegBones()
      const humanoid = {
        getNormalizedBoneNode: (boneName: string) => {
          switch (boneName) {
            case 'leftUpperLeg':
              return bones.leftUpperLeg
            case 'leftLowerLeg':
              return bones.leftLowerLeg
            case 'rightUpperLeg':
              return bones.rightUpperLeg
            case 'rightLowerLeg':
              return bones.rightLowerLeg
            default:
              return null
          }
        },
      } as unknown as VRMHumanoid

      const vrm = { humanoid } as VRM

      return { vrm, bones }
    }

    it('しゃがみ時、太ももは前へ上がり膝は後ろへ曲がる', () => {
      const { vrm, bones } = createMockVRMWithBones()

      applyKneeBend(vrm, 0.2, DEFAULT_LEG_LENGTH)

      // アバターが +Z を向くので、太ももを前へ上げるのは X 軸回りの負、膝はその逆
      expect(bones.leftUpperLeg.rotation.x).toBeLessThan(0)
      expect(bones.rightUpperLeg.rotation.x).toBeLessThan(0)
      expect(bones.leftLowerLeg.rotation.x).toBeGreaterThan(0)
      expect(bones.rightLowerLeg.rotation.x).toBeGreaterThan(0)
    })

    it('下がった量が脚の長さを超えても曲げは最大で止まる', () => {
      const { vrm: deep, bones: deepBones } = createMockVRMWithBones()
      const { vrm: full, bones: fullBones } = createMockVRMWithBones()

      applyKneeBend(deep, DEFAULT_LEG_LENGTH * 2, DEFAULT_LEG_LENGTH)
      // 遊びを引いた量が 脚の長さ + なめらかにする幅 なら、縮める量が脚の長さ以上になり比が 1 に丸められる
      applyKneeBend(
        full,
        DEFAULT_LEG_LENGTH + KNEE_BEND_DEADZONE + KNEE_BEND_SOFTNESS,
        DEFAULT_LEG_LENGTH,
      )

      expect(deepBones.leftLowerLeg.rotation.x).toBeCloseTo(fullBones.leftLowerLeg.rotation.x)
      expect(deepBones.leftLowerLeg.rotation.x).toBeCloseTo(Math.PI)
    })
  })

  describe('applyUpperBodyRotation', () => {
    // 上半身ボーン付きVRMモックを作成するヘルパー関数
    function createMockVRMWithUpperBodyBones() {
      const spine = new Object3D()
      const chest = new Object3D()
      const head = new Object3D()
      const humanoid = {
        getNormalizedBoneNode: (boneName: string) => {
          switch (boneName) {
            case 'spine':
              return spine
            case 'chest':
              return chest
            case 'head':
              return head
            default:
              return null
          }
        },
      } as unknown as VRMHumanoid

      const vrm = { humanoid } as VRM

      return { vrm, spine, chest, head }
    }

    function getBoneEuler(bone: Object3D): Euler {
      return new Euler().setFromQuaternion(bone.quaternion, 'YXZ')
    }

    it('yawがspine/chest/headにROTATION_DISTRIBUTIONで分散される', () => {
      const { vrm, spine, chest, head } = createMockVRMWithUpperBodyBones()
      const yaw = 1.0

      applyUpperBodyRotation(vrm, yaw, 0)

      expect(getBoneEuler(spine).y).toBeCloseTo(yaw * ROTATION_DISTRIBUTION.spine)
      expect(getBoneEuler(chest).y).toBeCloseTo(yaw * ROTATION_DISTRIBUTION.chest)
      expect(getBoneEuler(head).y).toBeCloseTo(yaw * ROTATION_DISTRIBUTION.head)
    })

    // このモックには upperChest・neck が無いので、首の分も head が持つ
    it('背中を曲げ始める角度より浅い pitch は head のみに適用される', () => {
      const { vrm, spine, chest, head } = createMockVRMWithUpperBodyBones()
      // DEFAULT_TORSO_BEND.startPitch（15°）より浅い下向き
      const pitch = 0.2

      applyUpperBodyRotation(vrm, 0, pitch)

      expect(getBoneEuler(spine).x).toBeCloseTo(0)
      expect(getBoneEuler(chest).x).toBeCloseTo(0)
      expect(getBoneEuler(head).x).toBeCloseTo(pitch)
    })

    it('roll（首かしげ）はheadのみに適用される', () => {
      const { vrm, spine, chest, head } = createMockVRMWithUpperBodyBones()
      const roll = 0.3

      applyUpperBodyRotation(vrm, 0, 0, roll)

      expect(getBoneEuler(spine).z).toBeCloseTo(0)
      expect(getBoneEuler(chest).z).toBeCloseTo(0)
      expect(getBoneEuler(head).z).toBeCloseTo(roll)
    })

    it('roll省略時はheadのZ回転が0になる', () => {
      const { vrm, head } = createMockVRMWithUpperBodyBones()

      applyUpperBodyRotation(vrm, 0.5, 0.2)

      expect(getBoneEuler(head).z).toBeCloseTo(0)
    })
  })
})
