import type { VRM, VRMHumanoid } from '@pixiv/three-vrm'
import { Object3D, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { applyArmIK, applyHandRotation, xrLocalToWorldPosition } from '../armIK.js'
import type { TrackerPose, TrackerRole } from '../types.js'

/**
 * 左腕だけの VRM 1.0 を作る（アバターは +Z を向くので左腕は +X へ伸びる）
 * 肩 (0.2, 1.4, 0) → 肘 → 手首
 */
function createLeftArmVRM(): { vrm: VRM; hand: Object3D } {
  const scene = new Object3D()
  const upperArm = new Object3D()
  upperArm.position.set(0.2, 1.4, 0)
  const lowerArm = new Object3D()
  lowerArm.position.set(0.25, 0, 0)
  const hand = new Object3D()
  hand.position.set(0.25, 0, 0)
  scene.add(upperArm)
  upperArm.add(lowerArm)
  lowerArm.add(hand)
  scene.updateMatrixWorld(true)

  const bones: Record<string, Object3D> = {
    leftUpperArm: upperArm,
    leftLowerArm: lowerArm,
    leftHand: hand,
  }
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
  } as unknown as VRMHumanoid
  return { vrm: { scene, humanoid } as unknown as VRM, hand }
}

describe('applyArmIK と applyHandRotation', () => {
  it('正規化済み 6DoF トラッカー姿勢で手首の位置と向きが一致する（T ポーズ時）', () => {
    const { vrm, hand } = createLeftArmVRM()
    const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: {
        position: new Vector3(0.45, 1.2, 0.25),
        rotation: new Quaternion(),
      },
    }

    applyArmIK(vrm, trackers, new Quaternion())
    applyHandRotation(vrm, trackers)

    const wrist = hand.getWorldPosition(new Vector3())
    expect(wrist.distanceTo(new Vector3(0.45, 1.2, 0.25))).toBeLessThan(0.001)

    // T ポーズの正規化回転（単位回転）を VRM 1.0 左手ボーンへ当てると、指先 (+X_local) は -X を向く
    const handWorldQuat = hand.getWorldQuaternion(new Quaternion())
    const fingerWorld = new Vector3(1, 0, 0).applyQuaternion(handWorldQuat)
    expect(fingerWorld.x).toBeCloseTo(-1)
    expect(fingerWorld.y).toBeCloseTo(0)
  })

  it('TrackingSpaceTransform のスケール・回転・位置を掛けてから IK と手回転を適用する', () => {
    const { vrm, hand } = createLeftArmVRM()
    const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: {
        position: new Vector3(0.2, 0.6, 0.1),
        rotation: new Quaternion(),
      },
    }
    const spaceRot = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)

    applyArmIK(vrm, trackers, new Quaternion(), {
      position: new Vector3(0.05, 0, 0.05),
      rotation: spaceRot,
      scale: 2,
    })
    applyHandRotation(vrm, trackers, spaceRot)

    // (0.2, 0.6, 0.1) * 2 = (0.4, 1.2, 0.2)、+90° Y 回転で (0.2, 1.2, -0.4)、+ (0.05, 0, 0.05) = (0.25, 1.2, -0.35)
    const wrist = hand.getWorldPosition(new Vector3())
    expect(wrist.distanceTo(new Vector3(0.25, 1.2, -0.35))).toBeLessThan(0.001)

    // T ポーズの左手指先 (-X) が spaceRot (+90° Y) で +Z を向く
    const handWorldQuat = hand.getWorldQuaternion(new Quaternion())
    const fingerWorld = new Vector3(1, 0, 0).applyQuaternion(handWorldQuat)
    expect(fingerWorld.z).toBeCloseTo(1)
  })

  it('TrackingSpaceTransform に scale のみを渡した場合も position/rotation 省略でスケールが適用される', () => {
    const scaled = xrLocalToWorldPosition(new Vector3(0.225, 0.6, 0.125), { scale: 2 })
    expect(scaled.x).toBeCloseTo(0.45)
    expect(scaled.y).toBeCloseTo(1.2)
    expect(scaled.z).toBeCloseTo(0.25)

    const { vrm, hand } = createLeftArmVRM()
    const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: {
        position: new Vector3(0.225, 0.6, 0.125),
        rotation: new Quaternion(),
      },
    }
    applyArmIK(vrm, trackers, new Quaternion(), { scale: 2 })

    const wrist = hand.getWorldPosition(new Vector3())
    expect(wrist.distanceTo(new Vector3(0.45, 1.2, 0.25))).toBeLessThan(0.001)
  })

  it('回転のみ 3DoF は腕 IK をスキップして手回転のみ適用し、位置のみ 3DoF は腕 IK のみ適用する', () => {
    const { vrm, hand } = createLeftArmVRM()
    const initialPos = hand.getWorldPosition(new Vector3())

    // 回転のみ 3DoF
    const rotOnly: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: {
        position: null,
        rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2),
      },
    }
    applyArmIK(vrm, rotOnly, new Quaternion())
    applyHandRotation(vrm, rotOnly)
    expect(hand.getWorldPosition(new Vector3()).distanceTo(initialPos)).toBeCloseTo(0)
    const fingerAfterRot = new Vector3(1, 0, 0).applyQuaternion(
      hand.getWorldQuaternion(new Quaternion()),
    )
    expect(fingerAfterRot.z).toBeCloseTo(1)

    // 位置のみ 3DoF（前の回転をリセットせず位置だけ変えて、手回転が上書きされないことも確かめる）
    const targetPos = new Vector3(0.45, 1.2, 0.25)
    const posOnly: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: {
        position: targetPos,
        rotation: null,
      },
    }
    applyArmIK(vrm, posOnly, new Quaternion())
    const beforeHandRot = hand.quaternion.clone()
    applyHandRotation(vrm, posOnly)
    expect(hand.getWorldPosition(new Vector3()).distanceTo(targetPos)).toBeLessThan(0.001)
    expect(hand.quaternion.angleTo(beforeHandRot)).toBeCloseTo(0)
  })

  it('leftElbow トラッカー位置を与えると肘がその方向を向くように腕 IK が解かれる', () => {
    const { vrm, hand } = createLeftArmVRM()
    const targetHandPos = new Vector3(0.42, 1.35, -0.25)

    // 肘を真上（+Y）に引き上げるヒントと、真後ろ（+Z）に引くヒントで lowerArm の位置が変わることを確認
    const upElbowTrackers: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: { position: targetHandPos, rotation: null },
      leftElbow: { position: new Vector3(0.32, 1.9, -0.1), rotation: null },
    }
    applyArmIK(vrm, upElbowTrackers, new Quaternion())
    const lowerArm = vrm.humanoid?.getNormalizedBoneNode('leftLowerArm')
    expect(lowerArm).toBeTruthy()
    const elbowUpWorld = lowerArm!.getWorldPosition(new Vector3())
    expect(hand.getWorldPosition(new Vector3()).distanceTo(targetHandPos)).toBeLessThan(0.001)
    expect(elbowUpWorld.y).toBeGreaterThan(1.4)

    const backElbowTrackers: Partial<Record<TrackerRole, TrackerPose>> = {
      leftHand: { position: targetHandPos, rotation: null },
      leftElbow: { position: new Vector3(0.32, 1.1, 0.35), rotation: null },
    }
    applyArmIK(vrm, backElbowTrackers, new Quaternion())
    const elbowBackWorld = lowerArm!.getWorldPosition(new Vector3())
    expect(hand.getWorldPosition(new Vector3()).distanceTo(targetHandPos)).toBeLessThan(0.001)
    expect(elbowBackWorld.y).toBeLessThan(elbowUpWorld.y - 0.1)
    expect(elbowBackWorld.z).toBeGreaterThan(elbowUpWorld.z + 0.1)
  })
})
