import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { Object3D, Quaternion, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import { xrLocalToWorldPosition } from '../armIK.js'
import {
  applyTrackerCalibration,
  applyTrackerPoseCalibration,
  calibrateTrackers,
  canCalibrateTrackers,
  countActiveTrackers,
  createCalibratedTrackingSource,
  createTrackerCalibrationStore,
  DEFAULT_CALIBRATION_ROLES,
  extractHeadingYaw,
  MIN_CALIBRATION_TRACKER_COUNT,
} from '../trackerCalibration.js'
import { createTrackerSource } from '../trackerSource.js'
import type { Pose6DoF, TrackerPose, TrackerRole } from '../types.js'

const Y_AXIS = new Vector3(0, 1, 0)
const X_AXIS = new Vector3(1, 0, 0)
const Z_AXIS = new Vector3(0, 0, 1)

interface FbtRig {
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
function createFullBodyVRM(options?: { withChest?: boolean; withUpperChest?: boolean }): FbtRig {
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

/** VRM ローカル座標（+Z 前・+X 左）をトラッキング空間の期待位置へ写像する */
function expectedTrackingPos(
  vrmLocalPos: Vector3,
  spatialScale: number,
  groundOrigin: Vector3,
  headingYaw: number,
): Vector3 {
  const heading = new Quaternion().setFromAxisAngle(Y_AXIS, headingYaw)
  return new Vector3(
    -vrmLocalPos.x / spatialScale,
    vrmLocalPos.y / spatialScale,
    -vrmLocalPos.z / spatialScale,
  )
    .applyQuaternion(heading)
    .add(groundOrigin)
}

/** 6 点構成（head, leftHand, rightHand, hips, leftFoot, rightFoot）を組み立てる */
function build6PointTrackers(
  rig: FbtRig,
  options?: {
    spatialScale?: number
    groundOrigin?: Vector3
    headingYaw?: number
    headPitch?: number
    trackerAttachments?: Partial<
      Record<TrackerRole, { localOffset: Vector3; mountRot: Quaternion }>
    >
  },
): Partial<Record<TrackerRole, TrackerPose>> {
  const spatialScale = options?.spatialScale ?? 1
  const groundOrigin = options?.groundOrigin ?? new Vector3(0, 0, 0)
  const headingYaw = options?.headingYaw ?? 0
  const headingQuat = new Quaternion().setFromAxisAngle(Y_AXIS, headingYaw)
  const headPitchQuat = new Quaternion().setFromAxisAngle(X_AXIS, options?.headPitch ?? 0)

  const eyeVrm = rig.restVrmPositions.leftEye
    .clone()
    .add(rig.restVrmPositions.rightEye)
    .multiplyScalar(0.5)
  const headPos = expectedTrackingPos(eyeVrm, spatialScale, groundOrigin, headingYaw)
  const headRot = headingQuat.clone().multiply(headPitchQuat)

  const attachTracker = (role: TrackerRole, vrmBonePos: Vector3): Pose6DoF => {
    const attachment = options?.trackerAttachments?.[role]
    const bonePos = expectedTrackingPos(vrmBonePos, spatialScale, groundOrigin, headingYaw)
    if (!attachment) {
      return { position: bonePos, rotation: headingQuat.clone() }
    }
    // rawRot * mountRot = headingQuat => rawRot = headingQuat * mountRot^-1
    const rawRot = headingQuat.clone().multiply(attachment.mountRot.clone().invert())
    // bonePos = rawPos + rawRot * offsetInTrackerLocal => rawPos = bonePos - rawRot * offsetInTrackerLocal
    const rawPos = bonePos.clone().sub(attachment.localOffset.clone().applyQuaternion(rawRot))
    return { position: rawPos, rotation: rawRot }
  }

  return {
    head: { position: headPos, rotation: headRot },
    leftHand: attachTracker('leftHand', rig.restVrmPositions.leftHand),
    rightHand: attachTracker('rightHand', rig.restVrmPositions.rightHand),
    hips: attachTracker('hips', rig.restVrmPositions.hips),
    leftFoot: attachTracker('leftFoot', rig.restVrmPositions.leftFoot),
    rightFoot: attachTracker('rightFoot', rig.restVrmPositions.rightFoot),
  }
}

describe('trackerCalibration', () => {
  describe('countActiveTrackers / canCalibrateTrackers', () => {
    it('検出中のトラッカー数を数え、既定では 6 点未満で false、6 点以上で true を返す', () => {
      const dummyPose: Pose6DoF = { position: new Vector3(), rotation: new Quaternion() }

      expect(countActiveTrackers({})).toBe(0)
      expect(canCalibrateTrackers({})).toBe(false)

      const threePoints: Partial<Record<TrackerRole, TrackerPose>> = {
        head: dummyPose,
        leftHand: dummyPose,
        rightHand: dummyPose,
      }
      expect(countActiveTrackers(threePoints)).toBe(3)
      expect(canCalibrateTrackers(threePoints)).toBe(false)

      const fivePoints: Partial<Record<TrackerRole, TrackerPose>> = {
        ...threePoints,
        hips: dummyPose,
        leftFoot: dummyPose,
      }
      expect(countActiveTrackers(fivePoints)).toBe(5)
      expect(canCalibrateTrackers(fivePoints)).toBe(false)

      const sixPoints: Partial<Record<TrackerRole, TrackerPose>> = {
        ...fivePoints,
        rightFoot: dummyPose,
      }
      expect(MIN_CALIBRATION_TRACKER_COUNT).toBe(6)
      expect(countActiveTrackers(sixPoints)).toBe(6)
      expect(canCalibrateTrackers(sixPoints)).toBe(true)
    })

    it('トラッカー総数が 6 以上でも対象ロールが 1 つも無い場合は false を返す', () => {
      const dummyPose: Pose6DoF = { position: new Vector3(), rotation: new Quaternion() }
      const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
        head: dummyPose,
        leftHand: dummyPose,
        rightHand: dummyPose,
        hips: dummyPose,
        leftFoot: dummyPose,
        rightFoot: dummyPose,
      }

      expect(canCalibrateTrackers(trackers, { roles: ['chest', 'leftKnee'] })).toBe(false)
      expect(canCalibrateTrackers(trackers, { minTrackers: 3, roles: ['hips'] })).toBe(true)
    })
  })

  describe('extractHeadingYaw', () => {
    it('各方位および pitch/roll 混入・真下/真上向きでも水平正面 yaw を安定して抽出する', () => {
      const yaws = [0, Math.PI / 2, -Math.PI / 2, Math.PI * 0.75, -Math.PI * 0.3]
      for (const yaw of yaws) {
        const yawQuat = new Quaternion().setFromAxisAngle(Y_AXIS, yaw)
        const pitchRoll = new Quaternion()
          .setFromAxisAngle(X_AXIS, -0.45)
          .multiply(new Quaternion().setFromAxisAngle(Z_AXIS, 0.2))
        const combined = yawQuat.clone().multiply(pitchRoll)

        const extracted = extractHeadingYaw(combined)
        const expectedDir = new Vector3(0, 0, -1).applyQuaternion(yawQuat)
        const actualDir = new Vector3(0, 0, -1).applyAxisAngle(Y_AXIS, extracted)
        expect(actualDir.distanceTo(expectedDir)).toBeLessThan(1e-5)
      }

      // 真下向き（-90°）・真上向き（+90°）でも NaN にならず yaw を保つ
      for (const pitch of [-Math.PI / 2, Math.PI / 2]) {
        const yaw = 0.8
        const q = new Quaternion()
          .setFromAxisAngle(Y_AXIS, yaw)
          .multiply(new Quaternion().setFromAxisAngle(X_AXIS, pitch))
        const extracted = extractHeadingYaw(q)
        expect(Number.isFinite(extracted)).toBe(true)
        expect(extracted).toBeCloseTo(yaw, 4)
      }
    })
  })

  describe('calibrateTrackers / applyTrackerPoseCalibration / applyTrackerCalibration', () => {
    it('3 点・5 点では null を返し、6 点以上でキャリブレーションデータを生成する', () => {
      const rig = createFullBodyVRM()
      const full6 = build6PointTrackers(rig)

      const threePoints = {
        head: full6.head,
        leftHand: full6.leftHand,
        rightHand: full6.rightHand,
      }
      expect(calibrateTrackers(rig.vrm, threePoints)).toBeNull()

      const fivePoints = {
        ...threePoints,
        hips: full6.hips,
        leftFoot: full6.leftFoot,
      }
      expect(calibrateTrackers(rig.vrm, fivePoints)).toBeNull()

      const calibrated = calibrateTrackers(rig.vrm, full6)
      expect(calibrated).not.toBeNull()
      expect(calibrated!.trackerCount).toBe(6)
      expect(Object.keys(calibrated!.offsets).sort()).toEqual(['hips', 'leftFoot', 'rightFoot'])
      // 既定では head / leftHand / rightHand は除外される
      expect(calibrated!.offsets.head).toBeUndefined()
      expect(calibrated!.offsets.leftHand).toBeUndefined()
      expect(calibrated!.offsets.rightHand).toBeUndefined()
    })

    it('装着位置ずれ・装着回転ずれ・任意の立ち位置と向きを持つ 6 点トラッカーを剛体補正し、その後の回転後もボーン姿勢に一致させる', () => {
      const rig = createFullBodyVRM()
      const groundOrigin = new Vector3(2.0, 0, -1.5)
      const headingYaw = -Math.PI / 2 // ユーザーが +X 方向を向いて立っている
      const headPitch = -0.3 // 少し下を向いていても水平正面 yaw を基準にする

      const trackerAttachments = {
        hips: {
          localOffset: new Vector3(0.02, -0.04, -0.14), // 腰の前面（トラッカー座標系）から中心へのオフセット
          mountRot: new Quaternion()
            .setFromAxisAngle(Y_AXIS, 0.4)
            .multiply(new Quaternion().setFromAxisAngle(X_AXIS, -0.25)),
        },
        leftFoot: {
          localOffset: new Vector3(0.01, -0.08, -0.05),
          mountRot: new Quaternion()
            .setFromAxisAngle(Z_AXIS, 0.3)
            .multiply(new Quaternion().setFromAxisAngle(Y_AXIS, -0.5)),
        },
        rightFoot: {
          localOffset: new Vector3(-0.01, -0.08, -0.05),
          mountRot: new Quaternion().setFromAxisAngle(X_AXIS, 0.35),
        },
      }

      const calibTrackers = build6PointTrackers(rig, {
        groundOrigin,
        headingYaw,
        headPitch,
        trackerAttachments,
      })

      const calibration = calibrateTrackers(rig.vrm, calibTrackers)
      expect(calibration).not.toBeNull()
      expect(calibration!.referenceYaw).toBeCloseTo(headingYaw, 5)

      // キャリブレーション時の姿勢をそのまま適用すると、期待するボーン位置・向きに一致する
      const calibratedAtRest = applyTrackerCalibration(calibTrackers, calibration)
      for (const [role, boneName] of [
        ['hips', 'hips'],
        ['leftFoot', 'leftFoot'],
        ['rightFoot', 'rightFoot'],
      ] as const) {
        const pose = calibratedAtRest[role]!
        const expectedPos = expectedTrackingPos(
          rig.restVrmPositions[boneName],
          1,
          groundOrigin,
          headingYaw,
        )
        expect(pose.position!.distanceTo(expectedPos)).toBeLessThan(1e-5)
        const expectedRot = new Quaternion().setFromAxisAngle(Y_AXIS, headingYaw)
        expect(pose.rotation!.angleTo(expectedRot)).toBeLessThan(1e-5)
      }
      // 3 点（head / hands）は元のまま透過される
      expect(calibratedAtRest.head).toBe(calibTrackers.head)
      expect(calibratedAtRest.leftHand).toBe(calibTrackers.leftHand)
      expect(calibratedAtRest.rightHand).toBe(calibTrackers.rightHand)

      // その後、腰ボーンがさらに +90° Y回転＋前傾 30° した状態でも剛体として正しく追従する
      const deltaMotion = new Quaternion()
        .setFromAxisAngle(Y_AXIS, Math.PI / 2)
        .multiply(new Quaternion().setFromAxisAngle(X_AXIS, -0.5))
      const expectedMovedHipsRot = deltaMotion
        .clone()
        .multiply(new Quaternion().setFromAxisAngle(Y_AXIS, headingYaw))
      const movedHipsBonePos = new Vector3(2.3, 0.72, -1.2)

      // 物理トラッカーの姿勢: rawRot = expectedMovedHipsRot * mountRot^-1, rawPos = bonePos - rawRot * offset
      const movedRawHipsRot = expectedMovedHipsRot
        .clone()
        .multiply(trackerAttachments.hips.mountRot.clone().invert())
      const movedRawHipsPos = movedHipsBonePos
        .clone()
        .sub(trackerAttachments.hips.localOffset.clone().applyQuaternion(movedRawHipsRot))

      const movedCalibrated = applyTrackerPoseCalibration(
        { position: movedRawHipsPos, rotation: movedRawHipsRot },
        calibration!.offsets.hips!,
      )
      expect(movedCalibrated.position!.distanceTo(movedHipsBonePos)).toBeLessThan(1e-5)
      expect(movedCalibrated.rotation!.angleTo(expectedMovedHipsRot)).toBeLessThan(1e-5)
    })

    it('spatialScale != 1（例: 0.5）でも xrLocalToWorldPosition(scale) 適用後にアバター基本姿勢のボーン高さと一致する', () => {
      const rig = createFullBodyVRM()
      const spatialScale = 0.5
      const groundOrigin = new Vector3(0.4, 0, -0.6)
      const headingYaw = 0.5

      const trackers = build6PointTrackers(rig, {
        spatialScale,
        groundOrigin,
        headingYaw,
        trackerAttachments: {
          hips: {
            localOffset: new Vector3(0, 0, -0.1),
            mountRot: new Quaternion().setFromAxisAngle(Y_AXIS, 0.3),
          },
        },
      })

      const calibration = calibrateTrackers(rig.vrm, trackers, { spatialScale })
      expect(calibration).not.toBeNull()
      expect(calibration!.spatialScale).toBe(spatialScale)

      const applied = applyTrackerCalibration(trackers, calibration)
      const worldHips = xrLocalToWorldPosition(applied.hips!.position!, { scale: spatialScale })
      expect(worldHips.y).toBeCloseTo(rig.restVrmPositions.hips.y, 5)
    })

    it('RotationOnlyPose と PositionOnlyPose を含む 8 点構成を正しくキャリブレーション・適用する', () => {
      const rig = createFullBodyVRM()
      const base6 = build6PointTrackers(rig)
      const rotBias = new Quaternion().setFromAxisAngle(Z_AXIS, 0.6)
      const posBias = new Vector3(0.12, -0.05, 0.08)

      const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
        ...base6,
        // 回転のみの IMU トラッカー（chest）
        chest: { position: null, rotation: rotBias.clone().invert() },
        // 位置のみのトラッカー（leftElbow）
        leftElbow: {
          position: expectedTrackingPos(rig.restVrmPositions.leftLowerArm, 1, new Vector3(), 0).sub(
            posBias,
          ),
          rotation: null,
        },
      }

      const calibration = calibrateTrackers(rig.vrm, trackers)
      expect(calibration).not.toBeNull()
      expect(calibration!.trackerCount).toBe(8)

      expect(calibration!.offsets.chest?.positionOffset).toBeNull()
      expect(calibration!.offsets.chest?.rotationOffset?.angleTo(rotBias)).toBeLessThan(1e-5)

      expect(calibration!.offsets.leftElbow?.rotationOffset).toBeNull()
      expect(calibration!.offsets.leftElbow?.positionOffset?.distanceTo(posBias)).toBeLessThan(1e-5)

      const applied = applyTrackerCalibration(trackers, calibration)
      expect(applied.chest?.position).toBeNull()
      expect(applied.chest?.rotation?.angleTo(new Quaternion())).toBeLessThan(1e-5)

      const expectedElbow = expectedTrackingPos(
        rig.restVrmPositions.leftLowerArm,
        1,
        new Vector3(),
        0,
      )
      expect(applied.leftElbow?.rotation).toBeNull()
      expect(applied.leftElbow?.position?.distanceTo(expectedElbow)).toBeLessThan(1e-5)
    })

    it('しゃがみ・ボーン回転中や vrm.scene 変換中でも基本姿勢基準でキャリブレーションされる', () => {
      const rig = createFullBodyVRM()
      const trackers = build6PointTrackers(rig)

      // VRM を大きくしゃがませて scene も回転・移動・スケール変更する
      rig.bones.hips.position.set(0.3, 0.5, -0.2)
      rig.bones.hips.rotation.y = 1.2
      rig.bones.leftLowerLeg.rotation.x = 1.0
      rig.scene.position.set(5, 0, -4)
      rig.scene.rotation.y = Math.PI / 3
      rig.scene.scale.setScalar(2)
      rig.scene.updateMatrixWorld(true)

      const calibration = calibrateTrackers(rig.vrm, trackers)
      expect(calibration).not.toBeNull()

      const applied = applyTrackerCalibration(trackers, calibration)
      expect(applied.hips?.position?.y).toBeCloseTo(rig.restVrmPositions.hips.y, 5)
      expect(applied.leftFoot?.position?.y).toBeCloseTo(rig.restVrmPositions.leftFoot.y, 5)
    })

    it('chest ボーンが無い VRM では upperChest / spine へフォールバックする', () => {
      const rig = createFullBodyVRM({ withChest: false, withUpperChest: true })
      const base6 = build6PointTrackers(rig)
      const chestTrackerPos = expectedTrackingPos(
        rig.restVrmPositions.upperChest,
        1,
        new Vector3(),
        0,
      ).add(new Vector3(0, 0, -0.15))

      const trackers: Partial<Record<TrackerRole, TrackerPose>> = {
        ...base6,
        chest: { position: chestTrackerPos, rotation: new Quaternion() },
      }

      const calibration = calibrateTrackers(rig.vrm, trackers)
      expect(calibration?.offsets.chest?.positionOffset?.z).toBeCloseTo(0.15, 5)
    })

    it('applyTrackerPoseCalibration は出力先に同一オブジェクトを渡すインプレース更新でも壊れない', () => {
      const pos = new Vector3(1, 2, 3)
      const rot = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 2)
      const offset = {
        positionOffset: new Vector3(0, 0, 1),
        rotationOffset: new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 2),
      }

      const expected = applyTrackerPoseCalibration(
        { position: pos.clone(), rotation: rot.clone() },
        offset,
      )
      applyTrackerPoseCalibration({ position: pos, rotation: rot }, offset, pos, rot)

      expect(pos.distanceTo(expected.position!)).toBeLessThan(1e-6)
      expect(rot.angleTo(expected.rotation!)).toBeLessThan(1e-6)
    })

    it('calibration が null/undefined のとき applyTrackerCalibration は元のマップをそのまま返す', () => {
      const rig = createFullBodyVRM()
      const trackers = build6PointTrackers(rig)
      expect(applyTrackerCalibration(trackers, null)).toBe(trackers)
      expect(applyTrackerCalibration(trackers, undefined)).toBe(trackers)
    })

    it('DEFAULT_CALIBRATION_ROLES に 8 部位が含まれ、roles 明示時は head/hand も対象に含められる', () => {
      expect(DEFAULT_CALIBRATION_ROLES).toEqual([
        'hips',
        'chest',
        'leftElbow',
        'rightElbow',
        'leftKnee',
        'rightKnee',
        'leftFoot',
        'rightFoot',
      ])
      const rig = createFullBodyVRM()
      const trackers = build6PointTrackers(rig)
      const calibration = calibrateTrackers(rig.vrm, trackers, { roles: ['leftHand', 'hips'] })
      expect(calibration?.offsets.leftHand).toBeDefined()
      expect(calibration?.offsets.hips).toBeDefined()
      expect(calibration?.offsets.leftFoot).toBeUndefined()
    })
  })

  describe('createTrackerCalibrationStore', () => {
    it('初期状態は uncalibrated で、6 点未満の失敗時は既存状態を維持し通知しない', () => {
      const rig = createFullBodyVRM()
      const full6 = build6PointTrackers(rig)
      const store = createTrackerCalibrationStore()
      const listener = vi.fn()
      const unsubscribe = store.subscribe(listener)

      expect(store.getStatus()).toBe('uncalibrated')
      expect(store.getCalibration()).toBeNull()

      // 3 点での失敗は状態を変えず通知しない
      expect(
        store.calibrate(rig.vrm, {
          head: full6.head,
          leftHand: full6.leftHand,
          rightHand: full6.rightHand,
        }),
      ).toBeNull()
      expect(listener).not.toHaveBeenCalled()

      // 6 点で成功
      const saved = store.calibrate(rig.vrm, full6)
      expect(saved).not.toBeNull()
      expect(store.getStatus()).toBe('calibrated')
      expect(store.getCalibration()).toBe(saved)
      expect(listener).toHaveBeenCalledTimes(1)

      // 再度 3 点で失敗しても既存のキャリブレーションを壊さない
      expect(store.calibrate(rig.vrm, { head: full6.head })).toBeNull()
      expect(store.getCalibration()).toBe(saved)
      expect(listener).toHaveBeenCalledTimes(1)

      // クリアすると通知される（2 回目以降は通知しない）
      store.clear()
      expect(store.getStatus()).toBe('uncalibrated')
      expect(store.getCalibration()).toBeNull()
      expect(listener).toHaveBeenCalledTimes(2)

      store.clear()
      expect(listener).toHaveBeenCalledTimes(2)

      // setCalibration の購読・解除
      store.setCalibration(saved)
      expect(store.getCalibration()).toBe(saved)
      expect(listener).toHaveBeenCalledTimes(3)

      unsubscribe()
      store.clear()
      expect(listener).toHaveBeenCalledTimes(3)
    })
  })

  describe('createCalibratedTrackingSource', () => {
    it('未キャリブレーション時は生フレームを透過し、キャリブレーション後は指データを保ったままゼロアロケーションで補正する', () => {
      const rig = createFullBodyVRM()
      const rawSource = createTrackerSource({ id: 'fbt' })
      const store = createTrackerCalibrationStore()
      const calibratedSource = createCalibratedTrackingSource(rawSource, store)

      // 非アクティブ時は null を返す
      expect(calibratedSource.sample(0.016)).toBeNull()
      expect(calibratedSource.getRawFrame()).toBeNull()

      const trackers = build6PointTrackers(rig, {
        trackerAttachments: {
          hips: {
            localOffset: new Vector3(0, 0, -0.15),
            mountRot: new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 4),
          },
        },
      })
      for (const [role, pose] of Object.entries(trackers)) {
        if (pose) rawSource.setTracker(role as TrackerRole, pose.position, pose.rotation)
      }
      rawSource.setFingers({
        fingers: { left: { thumb: 0.2, index: 0.5, middle: 0, ring: 0, little: 0 } },
      })

      // 未キャリブレーション時は生姿勢のまま
      const uncalibratedFrame = calibratedSource.sample(0.016)
      expect(uncalibratedFrame?.trackers.hips?.position?.distanceTo(trackers.hips!.position!)).toBe(
        0,
      )
      expect(uncalibratedFrame?.fingers?.fingers.left?.index).toBe(0.5)

      // getRawFrame() を使ってキャリブレーションを実行する
      store.calibrate(rig.vrm, calibratedSource.getRawFrame()!.trackers)

      const frame1 = calibratedSource.sample(0.016)
      expect(frame1).not.toBeNull()
      expect(
        frame1!.trackers.hips?.position?.distanceTo(
          rig.restVrmPositions.hips
            .clone()
            .setX(-rig.restVrmPositions.hips.x)
            .setZ(-rig.restVrmPositions.hips.z),
        ),
      ).toBeLessThan(1e-5)
      expect(frame1!.fingers?.fingers.left?.index).toBe(0.5)

      // 次のフレームもスロットオブジェクト参照が再利用される（ゼロアロケーション）
      const frame2 = calibratedSource.sample(0.016)
      expect(frame2).toBe(frame1)
      expect(frame2!.trackers.hips).toBe(frame1!.trackers.hips)

      // キャリブレーション済みでも getRawFrame() は未補正の生姿勢を返すため、再キャリブレーションで二重補正されない
      const rawBeforeRecalib = calibratedSource.getRawFrame()!
      expect(
        rawBeforeRecalib.trackers.hips?.position?.distanceTo(trackers.hips!.position!),
      ).toBeLessThan(1e-6)
      store.calibrate(rig.vrm, rawBeforeRecalib.trackers)
      const frameAfterRecalib = calibratedSource.sample(0.016)
      expect(frameAfterRecalib!.trackers.hips?.position?.y).toBeCloseTo(
        rig.restVrmPositions.hips.y,
        5,
      )
    })
  })
})
