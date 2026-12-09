import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { Object3D, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { applyFullBodyTracking, applyLegIK, hasFullBodyTrackers } from '../fullBodyIK.js'
import { calibrateTrackers, createCalibratedTrackingSource } from '../trackerCalibration.js'
import { createTrackerSource } from '../trackerSource.js'
import type { TrackerPose, TrackerRole } from '../types.js'
import { VRM_FACING_OFFSET } from '../vrIK.js'

const Y_AXIS = new Vector3(0, 1, 0)
const X_AXIS = new Vector3(1, 0, 0)

interface FullBodyRig {
  readonly vrm: VRM
  readonly scene: Object3D
  readonly bones: Record<string, Object3D>
  readonly restWorldPositions: Record<string, Vector3>
}

/**
 * VRM 1.0 規約（アバターローカル +Z 前、vrm.scene を Ry(π) でワールド -Z 正面に配置）のフルボディリグを構築する。
 */
function createFullBodyTestVRM(options?: {
  withChest?: boolean
  withNeck?: boolean
  upperLegLength?: number
  lowerLegLength?: number
}): FullBodyRig {
  const withChest = options?.withChest ?? true
  const withNeck = options?.withNeck ?? true
  const upperLegLength = options?.upperLegLength ?? 0.4
  const lowerLegLength = options?.lowerLegLength ?? 0.4

  const scene = new Object3D()
  scene.rotation.set(0, Math.PI, 0)
  const bones: Record<string, Object3D> = {}

  const addBone = (name: string, parent: Object3D, x: number, y: number, z: number): Object3D => {
    const node = new Object3D()
    node.name = name
    node.position.set(x, y, z)
    parent.add(node)
    bones[name] = node
    return node
  }

  const hips = addBone('hips', scene, 0, 0.9, 0)
  const spine = addBone('spine', hips, 0, 0.15, 0)
  const torsoTop = withChest ? addBone('chest', spine, 0, 0.2, 0) : spine
  const neck = withNeck ? addBone('neck', torsoTop, 0, 0.18, 0) : torsoTop
  const head = addBone('head', neck, 0, withNeck ? 0.1 : 0.28, 0)
  addBone('leftEye', head, 0.03, 0.06, 0.08)
  addBone('rightEye', head, -0.03, 0.06, 0.08)

  const leftUpperArm = addBone('leftUpperArm', torsoTop, 0.18, 0.14, 0)
  const leftLowerArm = addBone('leftLowerArm', leftUpperArm, 0.26, 0, 0)
  addBone('leftHand', leftLowerArm, 0.24, 0, 0)

  const rightUpperArm = addBone('rightUpperArm', torsoTop, -0.18, 0.14, 0)
  const rightLowerArm = addBone('rightLowerArm', rightUpperArm, -0.26, 0, 0)
  addBone('rightHand', rightLowerArm, -0.24, 0, 0)

  const leftUpperLeg = addBone('leftUpperLeg', hips, 0.1, -0.05, 0)
  const leftLowerLeg = addBone('leftLowerLeg', leftUpperLeg, 0, -upperLegLength, 0)
  addBone('leftFoot', leftLowerLeg, 0, -lowerLegLength, 0)

  const rightUpperLeg = addBone('rightUpperLeg', hips, -0.1, -0.05, 0)
  const rightLowerLeg = addBone('rightLowerLeg', rightUpperLeg, 0, -upperLegLength, 0)
  addBone('rightFoot', rightLowerLeg, 0, -lowerLegLength, 0)

  scene.updateMatrixWorld(true)

  const restWorldPositions: Record<string, Vector3> = {}
  for (const [name, bone] of Object.entries(bones)) {
    restWorldPositions[name] = bone.getWorldPosition(new Vector3())
  }

  const normalizedRestPose: VRMPose = {
    hips: { position: [0, 0.9, 0] },
  }
  // ADR: テスト対象の正規化ボーン階層のみ差し替える最小モックを構築する
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
    normalizedRestPose,
  } as unknown as VRMHumanoid
  const vrm = { scene, humanoid } as unknown as VRM

  return { vrm, scene, bones, restWorldPositions }
}

function buildRest6PointTrackers(rig: FullBodyRig): Partial<Record<TrackerRole, TrackerPose>> {
  const eyeMid = rig.restWorldPositions.leftEye
    .clone()
    .add(rig.restWorldPositions.rightEye)
    .multiplyScalar(0.5)
  return {
    head: { position: eyeMid, rotation: new Quaternion() },
    leftHand: { position: rig.restWorldPositions.leftHand.clone(), rotation: new Quaternion() },
    rightHand: { position: rig.restWorldPositions.rightHand.clone(), rotation: new Quaternion() },
    hips: { position: rig.restWorldPositions.hips.clone(), rotation: new Quaternion() },
    leftFoot: { position: rig.restWorldPositions.leftFoot.clone(), rotation: new Quaternion() },
    rightFoot: { position: rig.restWorldPositions.rightFoot.clone(), rotation: new Quaternion() },
  }
}

describe('hasFullBodyTrackers', () => {
  it('3点のみでは false、身体トラッカーを1つでも含むと true を返す', () => {
    expect(
      hasFullBodyTrackers({
        head: { position: new Vector3(0, 1.5, 0), rotation: new Quaternion() },
        leftHand: { position: new Vector3(-0.5, 1.3, 0), rotation: new Quaternion() },
        rightHand: { position: new Vector3(0.5, 1.3, 0), rotation: new Quaternion() },
      }),
    ).toBe(false)

    expect(
      hasFullBodyTrackers({
        head: { position: new Vector3(0, 1.5, 0), rotation: new Quaternion() },
        hips: { position: new Vector3(0, 0.9, 0), rotation: new Quaternion() },
      }),
    ).toBe(true)
  })
})

describe('applyLegIK と applyFullBodyTracking', () => {
  it('6点 FBT（腰・両足・頭・両手）で腰と両足の位置・回転が一致し、膝が前方へ曲がる', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)

    // 腰を 15cm 下げ、左足を少し前に踏み出し、右足を後ろへ引き、足を外向きに回す
    const hipsPos = rig.restWorldPositions.hips.clone().add(new Vector3(0, -0.15, 0))
    const hipsRot = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 12)
    const leftFootPos = new Vector3(-0.12, 0.12, -0.25)
    const leftFootRot = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 8)
    const rightFootPos = new Vector3(0.12, 0.08, 0.12)
    const rightFootRot = new Quaternion().setFromAxisAngle(X_AXIS, Math.PI / 10)
    const headRot = new Quaternion().setFromAxisAngle(Y_AXIS, -Math.PI / 10)

    trackers.hips = { position: hipsPos, rotation: hipsRot }
    trackers.leftFoot = { position: leftFootPos, rotation: leftFootRot }
    trackers.rightFoot = { position: rightFootPos, rotation: rightFootRot }
    // 頭の位置を与えると、目を HMD に重ねるために腰が動く。腰と脚の追従だけを見るので、頭は回転だけにする
    trackers.head = { position: null, rotation: headRot }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    expect(rig.bones.hips.getWorldPosition(new Vector3()).distanceTo(hipsPos)).toBeLessThan(0.001)
    expect(
      rig.bones.hips
        .getWorldQuaternion(new Quaternion())
        .angleTo(hipsRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)

    // 両足先がターゲット位置と回転に一致する
    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(leftFootPos)).toBeLessThan(
      0.001,
    )
    expect(
      rig.bones.rightFoot.getWorldPosition(new Vector3()).distanceTo(rightFootPos),
    ).toBeLessThan(0.001)
    expect(
      rig.bones.leftFoot
        .getWorldQuaternion(new Quaternion())
        .angleTo(leftFootRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)
    expect(
      rig.bones.rightFoot
        .getWorldQuaternion(new Quaternion())
        .angleTo(rightFootRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)

    // 膝（lowerLeg）が前方（-Z）へ曲がっている
    const leftKneeWorld = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())
    const leftHipWorld = rig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    expect(leftKneeWorld.z).toBeLessThan((leftHipWorld.z + leftFootPos.z) / 2)

    // 頭のワールド回転が一致する
    expect(
      rig.bones.head
        .getWorldQuaternion(new Quaternion())
        .angleTo(headRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)
  })

  it('8点・11点 FBT で胸・膝ポール・肘ポールが反映される', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)

    const chestRot = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 5)
    const headRot = new Quaternion().setFromAxisAngle(Y_AXIS, -Math.PI / 6)
    const leftFootTarget = new Vector3(-0.1, 0.25, -0.15)
    const leftKneeOutward = new Vector3(-0.45, 0.55, -0.3)
    const leftHandTarget = new Vector3(-0.35, 1.3, -0.25)
    const leftElbowHigh = new Vector3(-0.3, 1.85, -0.1)

    trackers.chest = { position: rig.restWorldPositions.chest.clone(), rotation: chestRot }
    trackers.head = { position: rig.restWorldPositions.leftEye.clone(), rotation: headRot }
    trackers.leftFoot = { position: leftFootTarget, rotation: new Quaternion() }
    trackers.leftKnee = { position: leftKneeOutward, rotation: null }
    trackers.leftHand = { position: leftHandTarget, rotation: new Quaternion() }
    trackers.leftElbow = { position: leftElbowHigh, rotation: null }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    // 胸ボーンのワールド回転が胸トラッカーと一致
    expect(
      rig.bones.chest
        .getWorldQuaternion(new Quaternion())
        .angleTo(chestRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)

    // 頭ボーンのワールド回転も維持される
    expect(
      rig.bones.head
        .getWorldQuaternion(new Quaternion())
        .angleTo(headRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)

    // 左膝が外側ポール方向（-X 側）へ開く
    const kneePos = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())
    expect(kneePos.x).toBeLessThan(-0.2)

    // 左肘が上方向ポールへ持ち上がる
    const elbowPos = rig.bones.leftLowerArm.getWorldPosition(new Vector3())
    expect(elbowPos.y).toBeGreaterThan(1.42)
  })

  it('回転のみ chest や位置のみ foot 等の 3DoF トラッカーが混在しても NaN にならず動作する', () => {
    const rig = createFullBodyTestVRM()
    const chestRot = new Quaternion().setFromAxisAngle(X_AXIS, 0.2)
    const footPos = new Vector3(-0.1, 0.15, -0.2)
    const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
      head: { position: new Vector3(0, 1.55, 0), rotation: new Quaternion() },
      hips: { position: null, rotation: new Quaternion() },
      chest: { position: null, rotation: chestRot },
      leftFoot: { position: footPos, rotation: null },
      leftKnee: { position: new Vector3(-0.15, 0.55, -0.35), rotation: null },
    }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(footPos)).toBeLessThan(
      0.001,
    )
    expect(
      rig.bones.chest
        .getWorldQuaternion(new Quaternion())
        .angleTo(chestRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)
    expect(Number.isFinite(rig.bones.leftUpperLeg.quaternion.x)).toBe(true)
  })

  it('装着位置・回転ずれを持つトラッカーをキャリブレーション後に動かしても正しく姿勢追従する', () => {
    const rig = createFullBodyTestVRM()
    const source = createTrackerSource({ id: 'ws-fbt' })
    const rawRest = buildRest6PointTrackers(rig)

    // 腰・左足に装着ずれ（回転 + ローカル位置ずれ）を仕込んだ T ポーズを供給する
    const hipsMountRot = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 3)
    const hipsMountLocalOffset = new Vector3(0.02, -0.05, -0.12)
    const footMountRot = new Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 6)
    const footMountLocalOffset = new Vector3(0, 0.04, 0.03)

    const setRawFromExpected = (
      role: TrackerRole,
      expectedPos: Vector3,
      expectedRot: Quaternion,
      mountRot: Quaternion,
      mountLocalOffset: Vector3,
    ) => {
      const rawRot = expectedRot.clone().multiply(mountRot.clone().invert())
      const rawPos = expectedPos.clone().sub(mountLocalOffset.clone().applyQuaternion(rawRot))
      source.setTracker(role, rawPos, rawRot)
    }

    source.setTracker('head', rawRest.head!.position, rawRest.head!.rotation)
    source.setTracker('leftHand', rawRest.leftHand!.position, rawRest.leftHand!.rotation)
    source.setTracker('rightHand', rawRest.rightHand!.position, rawRest.rightHand!.rotation)
    source.setTracker('rightFoot', rawRest.rightFoot!.position, rawRest.rightFoot!.rotation)
    setRawFromExpected(
      'hips',
      rawRest.hips!.position!,
      rawRest.hips!.rotation!,
      hipsMountRot,
      hipsMountLocalOffset,
    )
    setRawFromExpected(
      'leftFoot',
      rawRest.leftFoot!.position!,
      rawRest.leftFoot!.rotation!,
      footMountRot,
      footMountLocalOffset,
    )

    const initialRaw = source.sample(0)
    expect(initialRaw).not.toBeNull()
    const calibration = calibrateTrackers(rig.vrm, initialRaw!.trackers)
    expect(calibration).not.toBeNull()

    const calibratedSource = createCalibratedTrackingSource(source, () => calibration)

    // 装着ずれを保ったまま、腰を回転・移動し左足を上げる
    const movedHipsPos = new Vector3(0.15, 0.82, -0.1)
    const movedHipsRot = new Quaternion().setFromAxisAngle(Y_AXIS, -Math.PI / 4)
    const movedLeftFootPos = new Vector3(0.05, 0.2, -0.25)
    const movedLeftFootRot = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 6)

    setRawFromExpected('hips', movedHipsPos, movedHipsRot, hipsMountRot, hipsMountLocalOffset)
    setRawFromExpected(
      'leftFoot',
      movedLeftFootPos,
      movedLeftFootRot,
      footMountRot,
      footMountLocalOffset,
    )

    // 頭の位置を与えると、目を HMD に重ねるために腰が動く。腰と脚の追従だけを見るので、頭は回転だけにする
    source.setTracker('head', null, rawRest.head!.rotation)

    const frame = calibratedSource.sample(1 / 60)
    expect(frame).not.toBeNull()
    applyFullBodyTracking(rig.vrm, frame!.trackers, { delta: 1 / 60 })

    expect(rig.bones.hips.getWorldPosition(new Vector3()).distanceTo(movedHipsPos)).toBeLessThan(
      0.001,
    )
    expect(
      rig.bones.hips
        .getWorldQuaternion(new Quaternion())
        .angleTo(movedHipsRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)
    expect(
      rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(movedLeftFootPos),
    ).toBeLessThan(0.001)
    expect(
      rig.bones.leftFoot
        .getWorldQuaternion(new Quaternion())
        .angleTo(movedLeftFootRot.clone().multiply(VRM_FACING_OFFSET)),
    ).toBeLessThan(0.001)
  })

  it('足トラッカーが消えて 3 点構成に戻ったとき、直前の脚の曲がりがリセットされる', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    trackers.leftFoot = { position: new Vector3(-0.1, 0.3, -0.25), rotation: new Quaternion() }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })
    expect(rig.bones.leftLowerLeg.quaternion.angleTo(new Quaternion())).toBeGreaterThan(0.1)

    // 3 点のみに切り替え
    applyFullBodyTracking(
      rig.vrm,
      {
        head: trackers.head,
        leftHand: trackers.leftHand,
        rightHand: trackers.rightHand,
      },
      { delta: 1 / 60 },
    )
    expect(rig.bones.leftUpperLeg.quaternion.angleTo(new Quaternion())).toBeLessThan(0.001)
    expect(rig.bones.leftLowerLeg.quaternion.angleTo(new Quaternion())).toBeLessThan(0.001)
  })

  it('applyLegIK は kneePose が無くても足が前方に伸びている場合に膝を前方へ曲げる', () => {
    const rig = createFullBodyTestVRM()
    const targetPos = new Vector3(-0.1, 0.2, -0.2)
    applyLegIK(
      rig.vrm,
      { leftFoot: { position: targetPos, rotation: null } },
      VRM_FACING_OFFSET.clone(),
    )
    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(targetPos)).toBeLessThan(
      0.001,
    )
    expect(rig.bones.leftLowerLeg.getWorldPosition(new Vector3()).z).toBeLessThan(-0.1)
  })

  it('膝トラッカーが股関節〜足首ラインのわずかに後方（2cm）にあっても左右とも逆関節にならず前方へ曲がる', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    const leftFootPos = new Vector3(-0.1, 0.15, 0)
    const rightFootPos = new Vector3(0.1, 0.15, 0)

    trackers.leftFoot = { position: leftFootPos, rotation: new Quaternion() }
    trackers.rightFoot = { position: rightFootPos, rotation: new Quaternion() }
    trackers.leftKnee = { position: new Vector3(-0.1, 0.5, 0.02), rotation: null }
    trackers.rightKnee = { position: new Vector3(0.1, 0.5, 0.02), rotation: null }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(leftFootPos)).toBeLessThan(
      0.001,
    )
    expect(
      rig.bones.rightFoot.getWorldPosition(new Vector3()).distanceTo(rightFootPos),
    ).toBeLessThan(0.001)

    const leftHipWorld = rig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const leftKneeWorld = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())
    const rightHipWorld = rig.bones.rightUpperLeg.getWorldPosition(new Vector3())
    const rightKneeWorld = rig.bones.rightLowerLeg.getWorldPosition(new Vector3())

    expect(leftKneeWorld.z).toBeLessThan((leftHipWorld.z + leftFootPos.z) / 2 - 0.05)
    expect(rightKneeWorld.z).toBeLessThan((rightHipWorld.z + rightFootPos.z) / 2 - 0.05)

    // すねが太ももローカルで後方（-Z）へ屈曲していることを確かめる（逆関節なら +Z へ折れる）
    const leftShinInUpper = new Vector3(0, -1, 0).applyQuaternion(rig.bones.leftLowerLeg.quaternion)
    const rightShinInUpper = new Vector3(0, -1, 0).applyQuaternion(
      rig.bones.rightLowerLeg.quaternion,
    )
    expect(leftShinInUpper.z).toBeLessThan(-0.1)
    expect(rightShinInUpper.z).toBeLessThan(-0.1)
  })

  it('膝トラッカーが大きく後方（25cm）にあっても逆関節や極端な横跳ねを起こさず前方へ曲がる', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    const leftFootPos = new Vector3(-0.1, 0.15, 0)

    trackers.leftFoot = { position: leftFootPos, rotation: new Quaternion() }
    trackers.leftKnee = { position: new Vector3(-0.1, 0.5, 0.25), rotation: null }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    const leftHipWorld = rig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const leftKneeWorld = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())

    expect(leftKneeWorld.z).toBeLessThan((leftHipWorld.z + leftFootPos.z) / 2 - 0.05)
    expect(Math.abs(leftKneeWorld.x - leftHipWorld.x)).toBeLessThan(0.05)
  })

  it('極端な外側・内側の膝トラッカーでも逆関節を防ぎつつ、あぐら相当の外側開きは維持される', () => {
    const outwardRig = createFullBodyTestVRM()
    const outwardTrackers = buildRest6PointTrackers(outwardRig)
    const outwardFootPos = new Vector3(-0.1, 0.25, -0.15)
    outwardTrackers.leftFoot = { position: outwardFootPos, rotation: new Quaternion() }
    // 外側へ大きく開きつつ後方ノイズが混入した状態でも、外側開きを保ちながら後方折れを防ぐ
    outwardTrackers.leftKnee = { position: new Vector3(-0.45, 0.55, 0.02), rotation: null }

    applyFullBodyTracking(outwardRig.vrm, outwardTrackers, { delta: 1 / 60 })

    const outwardHip = outwardRig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const outwardKnee = outwardRig.bones.leftLowerLeg.getWorldPosition(new Vector3())
    expect(outwardKnee.x).toBeLessThan(-0.2)
    expect(outwardKnee.z).toBeLessThan((outwardHip.z + outwardFootPos.z) / 2)

    const inwardRig = createFullBodyTestVRM()
    const inwardTrackers = buildRest6PointTrackers(inwardRig)
    const inwardFootPos = new Vector3(-0.1, 0.2, 0)
    inwardTrackers.leftFoot = { position: inwardFootPos, rotation: new Quaternion() }
    inwardTrackers.leftKnee = { position: new Vector3(0.35, 0.5, 0.15), rotation: null }

    applyFullBodyTracking(inwardRig.vrm, inwardTrackers, { delta: 1 / 60 })

    const inwardHip = inwardRig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const inwardKnee = inwardRig.bones.leftLowerLeg.getWorldPosition(new Vector3())
    expect(inwardKnee.z).toBeLessThan((inwardHip.z + inwardFootPos.z) / 2)
  })

  it('6点 FBT で足を前方へ伸ばし爪先を下げた（底屈 45°）姿勢でも膝が下向き逆関節にならない', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    const leftFootPos = new Vector3(-0.1, 0.65, -0.63)
    // XR 空間（-Z 前・+X 右）で爪先を下げる底屈は X 軸回りの負回転
    const plantarflexRot = new Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 4)

    trackers.leftFoot = { position: leftFootPos, rotation: plantarflexRot }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    const leftHipWorld = rig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const leftKneeWorld = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())

    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(leftFootPos)).toBeLessThan(
      0.001,
    )
    expect(leftKneeWorld.y).toBeGreaterThan((leftHipWorld.y + leftFootPos.y) / 2)
  })

  it('6点 FBT で足を腰より高く前方へ上げた（ハイキック）姿勢でも膝が下向き逆関節にならない', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    const leftFootPos = new Vector3(-0.1, 1.05, -0.55)

    trackers.leftFoot = { position: leftFootPos, rotation: new Quaternion() }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    const leftHipWorld = rig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const leftKneeWorld = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())

    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(leftFootPos)).toBeLessThan(
      0.001,
    )
    expect(leftKneeWorld.y).toBeGreaterThan((leftHipWorld.y + leftFootPos.y) / 2)
  })

  it('体を丸めて頭が腰に近づいたとき、目が HMD に重なるよう腰がずれ、足はトラッカーに届いたまま', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    // 腰トラッカーは直立のまま、頭だけを 20cm 下げて 10cm 前へ出す。背骨は伸び縮みしないので、腰を動かさないと届かない
    const headPos = trackers.head!.position!.clone().add(new Vector3(0, -0.2, -0.1))
    trackers.head = { position: headPos, rotation: new Quaternion() }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    const eyeMid = rig.bones.leftEye
      .getWorldPosition(new Vector3())
      .add(rig.bones.rightEye.getWorldPosition(new Vector3()))
      .multiplyScalar(0.5)
    expect(eyeMid.distanceTo(headPos)).toBeLessThan(0.001)
    expect(
      rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(trackers.leftFoot!.position!),
    ).toBeLessThan(0.001)
    expect(
      rig.bones.rightFoot.getWorldPosition(new Vector3()).distanceTo(trackers.rightFoot!.position!),
    ).toBeLessThan(0.001)
    // 頭を優先した分だけ、腰は腰トラッカーから離れる
    expect(
      rig.bones.hips.getWorldPosition(new Vector3()).distanceTo(trackers.hips!.position!),
    ).toBeGreaterThan(0.05)
  })

  it('腰を 95° 前傾（前屈）した状態でも膝が後方へ折れず前方へ曲がる', () => {
    const rig = createFullBodyTestVRM()
    const trackers = buildRest6PointTrackers(rig)
    // XR 空間（-Z 前・+X 右）で前屈は X 軸回りの負回転
    const forwardBendRot = new Quaternion().setFromAxisAngle(X_AXIS, (-95 * Math.PI) / 180)
    const leftFootPos = new Vector3(-0.1, 0.15, 0)

    trackers.hips = { position: new Vector3(0, 0.85, 0), rotation: forwardBendRot }
    trackers.leftFoot = { position: leftFootPos, rotation: new Quaternion() }
    // 頭の位置を与えると、目を HMD に重ねるために腰が動く。腰と脚の追従だけを見るので、頭は回転だけにする
    trackers.head = { position: null, rotation: new Quaternion() }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    const leftHipWorld = rig.bones.leftUpperLeg.getWorldPosition(new Vector3())
    const leftKneeWorld = rig.bones.leftLowerLeg.getWorldPosition(new Vector3())
    expect(leftKneeWorld.z).toBeLessThan((leftHipWorld.z + leftFootPos.z) / 2)
  })

  it('すねが太ももより長いアバターで深くしゃがんだ（thighAngle > 90°）ときも太もも正面が裏返らない', () => {
    const rig = createFullBodyTestVRM({ upperLegLength: 0.35, lowerLegLength: 0.45 })
    const trackers = buildRest6PointTrackers(rig)
    const leftFootPos = new Vector3(-0.1, 0.6, 0)

    trackers.leftFoot = { position: leftFootPos, rotation: new Quaternion() }

    applyFullBodyTracking(rig.vrm, trackers, { delta: 1 / 60 })

    expect(rig.bones.leftFoot.getWorldPosition(new Vector3()).distanceTo(leftFootPos)).toBeLessThan(
      0.001,
    )

    // 膝が前へ突き出て太ももが水平より上を向いたとき、太もも正面（VRM ローカル +Z）は上向き（+Y）になる
    const upperFrontWorld = new Vector3(0, 0, 1).applyQuaternion(
      rig.bones.leftUpperLeg.getWorldQuaternion(new Quaternion()),
    )
    expect(upperFrontWorld.y).toBeGreaterThan(0.5)
  })
})
