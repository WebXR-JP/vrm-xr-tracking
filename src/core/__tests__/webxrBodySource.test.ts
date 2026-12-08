import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { Object3D, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { createCompositeTrackingSource } from '../compositeSource.js'
import { applyFullBodyTracking } from '../fullBodyIK.js'
import {
  computeChestRotationFromJoints,
  computeFootRotationFromJoints,
  computeHipsRotationFromJoints,
  createWebXRBodyTrackingSource,
  type WebXRBodyJoint,
  type XRBodyLike,
  type XRBodySpaceLike,
} from '../webxrBodySource.js'
import { createWebXRTrackingSource, type XRManagerLike } from '../webxrSource.js'

const X_AXIS = new Vector3(1, 0, 0)
const Y_AXIS = new Vector3(0, 1, 0)
const Z_AXIS = new Vector3(0, 0, 1)

function createPose(position: Vector3, orientation: Quaternion = new Quaternion()): XRPose {
  // ADR: WebXR の XRPose はブラウザ実装固有フィールドを含むため、テストで参照する transform のみを定義する。
  return {
    transform: {
      position: { x: position.x, y: position.y, z: position.z, w: 1 },
      orientation: { x: orientation.x, y: orientation.y, z: orientation.z, w: orientation.w },
      matrix: new Float32Array(16),
      inverse: {
        matrix: new Float32Array(16),
        position: { x: 0, y: 0, z: 0, w: 1 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
      },
    },
    linearVelocity: undefined,
    angularVelocity: undefined,
    emulatedPosition: false,
  } as unknown as XRPose
}

function createTPoseJointPositions(): Record<WebXRBodyJoint, Vector3> {
  return {
    hips: new Vector3(0, 0.9, 0),
    'spine-middle': new Vector3(0, 1.05, 0),
    'spine-upper': new Vector3(0, 1.2, 0),
    chest: new Vector3(0, 1.3, 0),
    neck: new Vector3(0, 1.45, 0),
    'left-shoulder': new Vector3(-0.08, 1.38, 0),
    'left-scapula': new Vector3(-0.12, 1.35, 0),
    'left-arm-upper': new Vector3(-0.18, 1.38, 0),
    'left-arm-lower': new Vector3(-0.44, 1.38, 0),
    'right-shoulder': new Vector3(0.08, 1.38, 0),
    'right-scapula': new Vector3(0.12, 1.35, 0),
    'right-arm-upper': new Vector3(0.18, 1.38, 0),
    'right-arm-lower': new Vector3(0.44, 1.38, 0),
    'left-upper-leg': new Vector3(-0.1, 0.85, 0),
    'left-lower-leg': new Vector3(-0.1, 0.45, 0),
    'left-foot-ankle': new Vector3(-0.1, 0.05, 0),
    'left-foot-ball': new Vector3(-0.1, 0.05, -0.15),
    'right-upper-leg': new Vector3(0.1, 0.85, 0),
    'right-lower-leg': new Vector3(0.1, 0.45, 0),
    'right-foot-ankle': new Vector3(0.1, 0.05, 0),
    'right-foot-ball': new Vector3(0.1, 0.05, -0.15),
  }
}

interface MockBodyHarness {
  readonly xr: XRManagerLike
  readonly joints: Partial<Record<WebXRBodyJoint, Vector3>>
  /** `getCamera()` が返す HMD の位置。書き換えると次の `sample` から反映される */
  readonly headPosition: Vector3
  setSessionActive(active: boolean): void
  setBodyEnabled(enabled: boolean): void
  setGetPoseBehavior(behavior: 'ok' | 'undefined' | 'throw'): void
  setInputSources(sources: XRInputSource[]): void
}

function createMockBodyHarness(
  initialJoints: Partial<Record<WebXRBodyJoint, Vector3>> = createTPoseJointPositions(),
): MockBodyHarness {
  const joints: Partial<Record<WebXRBodyJoint, Vector3>> = {}
  for (const [k, v] of Object.entries(initialJoints)) {
    if (v) joints[k as WebXRBodyJoint] = v.clone()
  }

  const spaceToJoint = new Map<XRBodySpaceLike, WebXRBodyJoint>()
  const jointToSpace = new Map<WebXRBodyJoint, XRBodySpaceLike>()
  const extraSpacePoses = new Map<XRSpace, XRPose>()

  const getOrCreateSpace = (joint: WebXRBodyJoint): XRBodySpaceLike => {
    let space = jointToSpace.get(joint)
    if (!space) {
      space = { jointName: joint } as XRBodySpaceLike
      jointToSpace.set(joint, space)
      spaceToJoint.set(space, joint)
    }
    return space
  }

  let sessionActive = true
  let bodyEnabled = true
  let getPoseBehavior: 'ok' | 'undefined' | 'throw' = 'ok'
  let inputSources: XRInputSource[] = []
  const headPosition = new Vector3(0, 1.6, 0)

  const body: XRBodyLike = {
    size: 83,
    get: (jointName) => (joints[jointName] ? getOrCreateSpace(jointName) : undefined),
  }

  const xrFrame = {
    get body() {
      return bodyEnabled ? body : null
    },
    getPose: (space: XRSpace) => {
      if (extraSpacePoses.has(space)) return extraSpacePoses.get(space)
      if (getPoseBehavior === 'throw') throw new Error('InvalidStateError')
      if (getPoseBehavior === 'undefined') return undefined
      const joint = spaceToJoint.get(space as XRBodySpaceLike)
      if (!joint) return undefined
      const pos = joints[joint]
      return pos ? createPose(pos) : undefined
    },
  } as unknown as XRFrame

  const xr: XRManagerLike = {
    isPresenting: true,
    getSession: () => (sessionActive ? ({ inputSources } as unknown as XRSession) : null),
    getReferenceSpace: () => ({}) as XRReferenceSpace,
    getFrame: () => xrFrame,
    getCamera: () => ({ position: headPosition.clone(), quaternion: new Quaternion() }),
  }

  return {
    xr,
    joints,
    headPosition,
    setSessionActive: (active) => {
      sessionActive = active
    },
    setBodyEnabled: (enabled) => {
      bodyEnabled = enabled
    },
    setGetPoseBehavior: (behavior) => {
      getPoseBehavior = behavior
    },
    setInputSources: (sources) => {
      inputSources = sources
    },
  }
}

function createFullBodyTestVRM(): {
  vrm: VRM
  scene: Object3D
  bones: Record<string, Object3D>
  restWorldPositions: Record<string, Vector3>
} {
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
  const chest = addBone('chest', spine, 0, 0.2, 0)
  const neck = addBone('neck', chest, 0, 0.18, 0)
  const head = addBone('head', neck, 0, 0.1, 0)
  addBone('leftEye', head, 0.03, 0.06, 0.08)
  addBone('rightEye', head, -0.03, 0.06, 0.08)

  const leftUpperArm = addBone('leftUpperArm', chest, 0.18, 0.14, 0)
  const leftLowerArm = addBone('leftLowerArm', leftUpperArm, 0.26, 0, 0)
  addBone('leftHand', leftLowerArm, 0.24, 0, 0)

  const rightUpperArm = addBone('rightUpperArm', chest, -0.18, 0.14, 0)
  const rightLowerArm = addBone('rightLowerArm', rightUpperArm, -0.26, 0, 0)
  addBone('rightHand', rightLowerArm, -0.24, 0, 0)

  const leftUpperLeg = addBone('leftUpperLeg', hips, 0.1, -0.05, 0)
  const leftLowerLeg = addBone('leftLowerLeg', leftUpperLeg, 0, -0.4, 0)
  addBone('leftFoot', leftLowerLeg, 0, -0.4, 0)

  const rightUpperLeg = addBone('rightUpperLeg', hips, -0.1, -0.05, 0)
  const rightLowerLeg = addBone('rightLowerLeg', rightUpperLeg, 0, -0.4, 0)
  addBone('rightFoot', rightLowerLeg, 0, -0.4, 0)

  scene.updateMatrixWorld(true)

  const restWorldPositions: Record<string, Vector3> = {}
  for (const [name, bone] of Object.entries(bones)) {
    restWorldPositions[name] = bone.getWorldPosition(new Vector3())
  }

  const normalizedRestPose: VRMPose = {
    hips: { position: [0, 0.9, 0] },
  }
  // ADR: テスト対象の正規化ボーン階層のみ差し替える最小モックを構築する。
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
    normalizedRestPose,
  } as unknown as VRMHumanoid
  const vrm = { scene, humanoid } as unknown as VRM

  return { vrm, scene, bones, restWorldPositions }
}

describe('ジョイント位置からの正規化回転ヘルパー', () => {
  describe('computeHipsRotationFromJoints', () => {
    it('T ポーズで単位クォータニオン、左 90° yaw・前傾 pitch・側屈 roll で期待通りの回転を返す', () => {
      const hips = new Vector3(0, 0.9, 0)
      const leftLeg = new Vector3(-0.1, 0.85, 0)
      const rightLeg = new Vector3(0.1, 0.85, 0)
      const spineMid = new Vector3(0, 1.05, 0)

      const tpose = computeHipsRotationFromJoints(hips, leftLeg, rightLeg, spineMid)
      expect(tpose).not.toBeNull()
      expect(tpose?.angleTo(new Quaternion())).toBeCloseTo(0)

      // 左 90° yaw (+Y 回り π/2)
      const yawQ = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 2)
      const yawResult = computeHipsRotationFromJoints(
        hips,
        leftLeg.clone().sub(hips).applyQuaternion(yawQ).add(hips),
        rightLeg.clone().sub(hips).applyQuaternion(yawQ).add(hips),
        spineMid.clone().sub(hips).applyQuaternion(yawQ).add(hips),
      )
      expect(yawResult?.angleTo(yawQ)).toBeCloseTo(0)

      // 前傾 pitch (+X 回り負角度: -Z 側へお辞儀)
      const pitchQ = new Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 6)
      const pitchResult = computeHipsRotationFromJoints(
        hips,
        leftLeg.clone().sub(hips).applyQuaternion(pitchQ).add(hips),
        rightLeg.clone().sub(hips).applyQuaternion(pitchQ).add(hips),
        spineMid.clone().sub(hips).applyQuaternion(pitchQ).add(hips),
      )
      expect(pitchResult?.angleTo(pitchQ)).toBeCloseTo(0)

      // 側屈 roll (-Z 回り: 右肩・右腰が下がる傾き)
      const rollQ = new Quaternion().setFromAxisAngle(Z_AXIS, -Math.PI / 8)
      const rollResult = computeHipsRotationFromJoints(
        hips,
        leftLeg.clone().sub(hips).applyQuaternion(rollQ).add(hips),
        rightLeg.clone().sub(hips).applyQuaternion(rollQ).add(hips),
        spineMid.clone().sub(hips).applyQuaternion(rollQ).add(hips),
      )
      expect(rollResult?.angleTo(rollQ)).toBeCloseTo(0)
    })

    it('股関節幅や脊椎長が退化している・同一直線上のときは null を返す', () => {
      const hips = new Vector3(0, 0.9, 0)
      // 左右股関節が近すぎる
      expect(
        computeHipsRotationFromJoints(
          hips,
          new Vector3(-0.005, 0.85, 0),
          new Vector3(0.005, 0.85, 0),
          new Vector3(0, 1.05, 0),
        ),
      ).toBeNull()
      // 脊椎が短すぎる
      expect(
        computeHipsRotationFromJoints(
          hips,
          new Vector3(-0.1, 0.85, 0),
          new Vector3(0.1, 0.85, 0),
          new Vector3(0, 0.91, 0),
        ),
      ).toBeNull()
      // 左右方向と上方向が平行
      expect(
        computeHipsRotationFromJoints(
          hips,
          new Vector3(-0.1, 0.9, 0),
          new Vector3(0.1, 0.9, 0),
          new Vector3(0.2, 0.9, 0),
        ),
      ).toBeNull()
    })
  })

  describe('computeChestRotationFromJoints', () => {
    it('T ポーズで単位クォータニオン、体幹ひねり・前傾で期待通りの回転を返し、退化時は null を返す', () => {
      const left = new Vector3(-0.12, 1.35, 0)
      const right = new Vector3(0.12, 1.35, 0)
      const spineUpper = new Vector3(0, 1.2, 0)
      const neck = new Vector3(0, 1.45, 0)

      const tpose = computeChestRotationFromJoints(left, right, spineUpper, neck)
      expect(tpose?.angleTo(new Quaternion())).toBeCloseTo(0)

      // ひねり yaw
      const pivot = new Vector3(0, 1.35, 0)
      const twistQ = new Quaternion().setFromAxisAngle(Y_AXIS, -Math.PI / 5)
      const twistResult = computeChestRotationFromJoints(
        left.clone().sub(pivot).applyQuaternion(twistQ).add(pivot),
        right.clone().sub(pivot).applyQuaternion(twistQ).add(pivot),
        spineUpper.clone().sub(pivot).applyQuaternion(twistQ).add(pivot),
        neck.clone().sub(pivot).applyQuaternion(twistQ).add(pivot),
      )
      expect(twistResult?.angleTo(twistQ)).toBeCloseTo(0)

      // 前傾 pitch
      const pitchQ = new Quaternion().setFromAxisAngle(X_AXIS, -Math.PI / 7)
      const pitchResult = computeChestRotationFromJoints(
        left.clone().sub(pivot).applyQuaternion(pitchQ).add(pivot),
        right.clone().sub(pivot).applyQuaternion(pitchQ).add(pivot),
        spineUpper.clone().sub(pivot).applyQuaternion(pitchQ).add(pivot),
        neck.clone().sub(pivot).applyQuaternion(pitchQ).add(pivot),
      )
      expect(pitchResult?.angleTo(pitchQ)).toBeCloseTo(0)

      // 退化入力
      expect(
        computeChestRotationFromJoints(
          new Vector3(-0.01, 1.35, 0),
          new Vector3(0.01, 1.35, 0),
          spineUpper,
          neck,
        ),
      ).toBeNull()
      expect(computeChestRotationFromJoints(left, right, new Vector3(0, 1.44, 0), neck)).toBeNull()
    })
  })

  describe('computeFootRotationFromJoints', () => {
    it('T ポーズで単位クォータニオン、しゃがみ時も水平維持、外向き yaw・つま先上げ pitch に追従する', () => {
      const ankle = new Vector3(-0.1, 0.05, 0)
      const ball = new Vector3(-0.1, 0.05, -0.15)
      const lowerLeg = new Vector3(-0.1, 0.45, 0)

      const tpose = computeFootRotationFromJoints(ankle, ball, lowerLeg)
      expect(tpose?.angleTo(new Quaternion())).toBeCloseTo(0)

      // しゃがみで膝が前方 (-Z) へ出ても足が水平に接地していればほぼ単位クォータニオンを維持する
      const squatLowerLeg = new Vector3(-0.1, 0.35, -0.22)
      const squat = computeFootRotationFromJoints(ankle, ball, squatLowerLeg)
      expect(squat?.angleTo(new Quaternion())).toBeCloseTo(0)

      // 外向き yaw (+Y 回り π/4)
      const yawQ = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 4)
      const yawBall = ball.clone().sub(ankle).applyQuaternion(yawQ).add(ankle)
      const yawResult = computeFootRotationFromJoints(ankle, yawBall, lowerLeg)
      expect(yawResult?.angleTo(yawQ)).toBeCloseTo(0)

      // つま先上げ pitch (+X 回り正角度)
      const pitchQ = new Quaternion().setFromAxisAngle(X_AXIS, Math.PI / 8)
      const raisedBall = ball.clone().sub(ankle).applyQuaternion(pitchQ).add(ankle)
      const pitchResult = computeFootRotationFromJoints(ankle, raisedBall, lowerLeg)
      expect(pitchResult?.angleTo(pitchQ)).toBeCloseTo(0)
    })

    it('ankle より ball が低い解剖学的傾斜を正の footPitchOffset で水平へ補正できる', () => {
      const alpha = 0.35 // 約 20° 下向きに傾いた ankle → ball
      const ankle = new Vector3(0.1, 0.08, 0)
      const ball = new Vector3(0.1, 0.08 - 0.15 * Math.sin(alpha), -0.15 * Math.cos(alpha))
      const lowerLeg = new Vector3(0.1, 0.45, 0)

      const uncompensated = computeFootRotationFromJoints(ankle, ball, lowerLeg, 0)
      expect(uncompensated).not.toBeNull()
      // 補正なしでは前方向 (-Z) が下向きに傾く
      const uncompensatedFwd = new Vector3(0, 0, -1).applyQuaternion(uncompensated as Quaternion)
      expect(uncompensatedFwd.y).toBeCloseTo(-Math.sin(alpha))

      // 正の footPitchOffset を右掛けすると水平 (0, 0, -1) に戻る
      const compensated = computeFootRotationFromJoints(ankle, ball, lowerLeg, alpha)
      expect(compensated?.angleTo(new Quaternion())).toBeCloseTo(0)
    })

    it('lowerLeg 欠損時はワールド上方向へフォールバックし、退化入力では null を返す', () => {
      const ankle = new Vector3(0, 0.05, 0)
      const ball = new Vector3(0, 0.05, -0.15)

      const noShin = computeFootRotationFromJoints(ankle, ball, null)
      expect(noShin?.angleTo(new Quaternion())).toBeCloseTo(0)

      // 足長が短すぎる
      expect(computeFootRotationFromJoints(ankle, new Vector3(0, 0.05, -0.01))).toBeNull()
      // 真上向きでワールド上方向と退化する
      expect(computeFootRotationFromJoints(ankle, new Vector3(0, 0.2, 0), null)).toBeNull()
    })
  })
})

describe('createWebXRBodyTrackingSource', () => {
  it('T ポーズの XRBody から全身 8 部位を正しい Pose 形式で抽出し fingers は返さない', () => {
    const harness = createMockBodyHarness()
    const source = createWebXRBodyTrackingSource({ getXR: () => harness.xr })

    const frame = source.sample(0.016)
    expect(frame).not.toBeNull()
    expect(frame?.fingers).toBeUndefined()
    expect(frame?.trackers.head).toBeUndefined()
    expect(frame?.trackers.leftHand).toBeUndefined()
    expect(frame?.trackers.rightHand).toBeUndefined()

    // 6DoF: hips, leftFoot, rightFoot
    expect(frame?.trackers.hips?.position?.toArray()).toEqual([0, 0.9, 0])
    expect(frame?.trackers.hips?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(frame?.trackers.leftFoot?.position?.toArray()).toEqual([-0.1, 0.05, 0])
    expect(frame?.trackers.leftFoot?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(frame?.trackers.rightFoot?.position?.toArray()).toEqual([0.1, 0.05, 0])
    expect(frame?.trackers.rightFoot?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)

    // RotationOnly: chest
    expect(frame?.trackers.chest?.position).toBeNull()
    expect(frame?.trackers.chest?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)

    // PositionOnly: elbows, knees
    expect(frame?.trackers.leftElbow?.position?.toArray()).toEqual([-0.44, 1.38, 0])
    expect(frame?.trackers.leftElbow?.rotation).toBeNull()
    expect(frame?.trackers.rightElbow?.position?.toArray()).toEqual([0.44, 1.38, 0])
    expect(frame?.trackers.rightElbow?.rotation).toBeNull()
    expect(frame?.trackers.leftKnee?.position?.toArray()).toEqual([-0.1, 0.45, 0])
    expect(frame?.trackers.leftKnee?.rotation).toBeNull()
    expect(frame?.trackers.rightKnee?.position?.toArray()).toEqual([0.1, 0.45, 0])
    expect(frame?.trackers.rightKnee?.rotation).toBeNull()
  })

  it('roles 指定と関数 getter による動的切替、footPitchOffset の静的値と関数 getter が効く', () => {
    const harness = createMockBodyHarness()
    const alpha = 0.35
    harness.joints['left-foot-ankle']?.set(-0.1, 0.08, 0)
    harness.joints['left-foot-ball']?.set(
      -0.1,
      0.08 - 0.15 * Math.sin(alpha),
      -0.15 * Math.cos(alpha),
    )

    // 静的 roles（上半身のみ）と静的 footPitchOffset
    let dynamicRoles: ('hips' | 'chest' | 'leftFoot')[] = ['hips', 'chest']
    let dynamicPitch = 0
    const source = createWebXRBodyTrackingSource({
      getXR: () => harness.xr,
      roles: () => dynamicRoles,
      footPitchOffset: () => dynamicPitch,
    })

    const frame1 = source.sample(0.016)
    expect(frame1?.trackers.hips).toBeDefined()
    expect(frame1?.trackers.chest).toBeDefined()
    expect(frame1?.trackers.leftFoot).toBeUndefined()
    expect(frame1?.trackers.leftElbow).toBeUndefined()

    // 動的切替で leftFoot を追加し footPitchOffset も有効化
    dynamicRoles = ['hips', 'leftFoot']
    dynamicPitch = alpha
    const frame2 = source.sample(0.016)
    expect(frame2?.trackers.chest).toBeUndefined()
    expect(frame2?.trackers.leftFoot?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)

    // 静的値オプションの検証
    const staticSource = createWebXRBodyTrackingSource({
      getXR: () => harness.xr,
      roles: ['leftFoot'],
      footPitchOffset: alpha,
    })
    const staticFrame = staticSource.sample(0.016)
    expect(staticFrame?.trackers.hips).toBeUndefined()
    expect(staticFrame?.trackers.leftFoot?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
  })

  it('脊椎・肩甲骨の欠損時は代替ジョイントへフォールバックし、補助ジョイント全欠損時は PositionOnly へ縮退する', () => {
    const harness = createMockBodyHarness()
    // spine-middle と left/right-scapula を削除し、代替ジョイントの spine-upper / arm-upper を使わせる
    delete harness.joints['spine-middle']
    delete harness.joints['left-scapula']
    delete harness.joints['right-scapula']

    const source = createWebXRBodyTrackingSource({ getXR: () => harness.xr })
    const fallbackFrame = source.sample(0.016)
    expect(fallbackFrame?.trackers.hips?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(fallbackFrame?.trackers.chest?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)

    // 補助ジョイントもさらに欠損させると hips / leftFoot は PositionOnlyPose に縮退する
    delete harness.joints['spine-upper']
    delete harness.joints.chest
    delete harness.joints['left-foot-ball']
    const degradedFrame = source.sample(0.016)
    expect(degradedFrame?.trackers.hips?.position?.toArray()).toEqual([0, 0.9, 0])
    expect(degradedFrame?.trackers.hips?.rotation).toBeNull()
    expect(degradedFrame?.trackers.leftFoot?.position?.toArray()).toEqual([-0.1, 0.05, 0])
    expect(degradedFrame?.trackers.leftFoot?.rotation).toBeNull()
  })

  it('session 終了や frame.body 欠損で即座に null を返し、一時的な getPose 失敗は staleTimeout 後にクリアする', () => {
    const harness = createMockBodyHarness()
    const source = createWebXRBodyTrackingSource({
      getXR: () => harness.xr,
      staleTimeoutSeconds: 0.5,
    })

    expect(source.sample(0.016)?.trackers.hips).toBeDefined()

    // 一時的な getPose 失敗は 0.5 秒未満なら維持し、0.5 秒経過でクリアして null を返す
    harness.setGetPoseBehavior('undefined')
    expect(source.sample(0.2)?.trackers.hips).toBeDefined()
    harness.setGetPoseBehavior('throw')
    expect(source.sample(0.2)?.trackers.hips).toBeDefined()
    expect(source.sample(0.15)).toBeNull()

    // 復帰後、frame.body === null になると即座にクリアされ null を返す
    harness.setGetPoseBehavior('ok')
    expect(source.sample(0.016)?.trackers.hips).toBeDefined()
    harness.setBodyEnabled(false)
    expect(source.sample(0.016)).toBeNull()

    // 再開後、session === null でも即座に null を返す
    harness.setBodyEnabled(true)
    expect(source.sample(0.016)?.trackers.hips).toBeDefined()
    harness.setSessionActive(false)
    expect(source.sample(0.016)).toBeNull()
  })

  it('staleTimeoutSeconds: 0 のときは getPose が失敗し続けても直前姿勢を無期限に維持する', () => {
    const harness = createMockBodyHarness()
    const source = createWebXRBodyTrackingSource({
      getXR: () => harness.xr,
      staleTimeoutSeconds: 0,
    })

    expect(source.sample(0.016)?.trackers.hips).toBeDefined()
    harness.setGetPoseBehavior('undefined')
    expect(source.sample(10)?.trackers.hips?.position?.toArray()).toEqual([0, 0.9, 0])
  })

  it('複数インスタンスで内部バッファや状態が共有されない', () => {
    const harnessA = createMockBodyHarness()
    const harnessB = createMockBodyHarness()
    harnessB.joints.hips?.set(1, 1.1, -0.5)

    const sourceA = createWebXRBodyTrackingSource({ getXR: () => harnessA.xr })
    const sourceB = createWebXRBodyTrackingSource({ getXR: () => harnessB.xr })

    const frameA = sourceA.sample(0.016)
    const frameB = sourceB.sample(0.016)
    expect(frameA).not.toBe(frameB)
    expect(frameA?.trackers.hips?.position?.toArray()).toEqual([0, 0.9, 0])
    expect(frameB?.trackers.hips?.position?.toArray()).toEqual([1, 1.1, -0.5])
  })
})

describe('createCompositeTrackingSource と applyFullBodyTracking の統合', () => {
  function createMockController(
    handedness: XRHandedness,
    gripSpace: XRSpace,
    triggerValue: number,
  ): XRInputSource {
    // ADR: WebXR の XRInputSource と Gamepad は読取専用 DOM 型のため、統合テストに必要な最小項目のみ定義する。
    return {
      handedness,
      gripSpace,
      hand: null,
      gamepad: {
        buttons: [
          { value: triggerValue, pressed: triggerValue > 0.5, touched: triggerValue > 0 },
          { value: 0, pressed: false, touched: false },
        ],
      },
    } as unknown as XRInputSource
  }

  it('webxrSource の 3 点＋指が優先され、残り 8 部位が webxrBodySource から供給される', () => {
    const harness = createMockBodyHarness()
    const leftSpace = {} as XRSpace
    const rightSpace = {} as XRSpace
    harness.setInputSources([
      createMockController('left', leftSpace, 0.8),
      createMockController('right', rightSpace, 0.2),
    ])

    const leftControllerPose = createPose(new Vector3(-0.68, 1.38, 0))
    const rightControllerPose = createPose(new Vector3(0.68, 1.38, 0))
    const origGetPose = harness.xr.getFrame()?.getPose
    const frame = harness.xr.getFrame() as XRFrame & {
      getPose: (space: XRSpace, ref: XRReferenceSpace) => XRPose | undefined
    }
    frame.getPose = (space, ref) => {
      if (space === leftSpace) return leftControllerPose
      if (space === rightSpace) return rightControllerPose
      return origGetPose?.call(frame, space, ref)
    }

    const webxrSource = createWebXRTrackingSource({
      getXR: () => harness.xr,
      gripToWristOffset: 0,
    })
    const bodySource = createWebXRBodyTrackingSource({ getXR: () => harness.xr })
    const composite = createCompositeTrackingSource([webxrSource, bodySource])

    const sampled = composite.sample(0.016)
    expect(sampled?.trackers.head?.position?.toArray()).toEqual([0, 1.6, 0])
    expect(sampled?.trackers.leftHand?.position?.toArray()).toEqual([-0.68, 1.38, 0])
    expect(sampled?.trackers.rightHand?.position?.toArray()).toEqual([0.68, 1.38, 0])
    expect(sampled?.fingers?.fingers.left?.index).toBe(0.8)
    expect(sampled?.trackers.hips?.position?.toArray()).toEqual([0, 0.9, 0])
    expect(sampled?.trackers.chest?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(sampled?.trackers.leftElbow?.position?.toArray()).toEqual([-0.44, 1.38, 0])
    expect(sampled?.trackers.leftFoot?.position?.toArray()).toEqual([-0.1, 0.05, 0])
  })

  it('T ポーズ維持・しゃがみ左足踏み出しひねり・body 消失時の 3 点フォールバックと脚リセットが機能する', () => {
    const rig = createFullBodyTestVRM()
    const harness = createMockBodyHarness()

    // VRM の基本姿勢にジョイント位置を揃える
    harness.joints.hips?.set(0, 0.9, 0)
    harness.joints['left-upper-leg']?.set(-0.1, 0.85, 0)
    harness.joints['right-upper-leg']?.set(0.1, 0.85, 0)
    harness.joints['spine-middle']?.set(0, 1.05, 0)
    harness.joints['spine-upper']?.set(0, 1.15, 0)
    harness.joints.chest?.set(0, 1.25, 0)
    harness.joints.neck?.set(0, 1.43, 0)
    harness.joints['left-foot-ankle']?.set(-0.1, 0.05, 0)
    harness.joints['left-foot-ball']?.set(-0.1, 0.05, -0.15)
    harness.joints['right-foot-ankle']?.set(0.1, 0.05, 0)
    harness.joints['right-foot-ball']?.set(0.1, 0.05, -0.15)
    // HMD は基本姿勢の目の位置に置く（目を HMD に重ねるために腰が動くので、体と矛盾しない位置にする）
    rig.scene.updateMatrixWorld(true)
    rig.bones.leftEye
      .getWorldPosition(harness.headPosition)
      .add(rig.bones.rightEye.getWorldPosition(new Vector3()))
      .multiplyScalar(0.5)

    const webxrSource = createWebXRTrackingSource({
      getXR: () => harness.xr,
      gripToWristOffset: 0,
    })
    const bodySource = createWebXRBodyTrackingSource({ getXR: () => harness.xr })
    const composite = createCompositeTrackingSource([webxrSource, bodySource])

    // 1. T ポーズ XRBody で腰・胸・脚がほぼ初期回転を維持する
    const tposeFrame = composite.sample(0.016)
    expect(tposeFrame).not.toBeNull()
    if (!tposeFrame) return
    applyFullBodyTracking(rig.vrm, tposeFrame.trackers, { delta: 0.016 })
    expect(rig.bones.hips.position.y).toBeCloseTo(0.9)
    expect(rig.bones.hips.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(rig.bones.chest.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)

    // 2. しゃがみ + 左足踏み出し + 胸ひねり + 左肘前出し
    harness.joints.hips?.set(0, 0.72, 0)
    harness.joints['left-upper-leg']?.set(-0.1, 0.67, 0)
    harness.joints['right-upper-leg']?.set(0.1, 0.67, 0)
    harness.joints['spine-middle']?.set(0, 0.87, 0)
    harness.joints['spine-upper']?.set(0, 0.97, 0)
    harness.joints.chest?.set(0, 1.07, 0)
    harness.joints.neck?.set(0, 1.25, 0)
    harness.headPosition.y -= 0.18

    const twistQ = new Quaternion().setFromAxisAngle(Y_AXIS, Math.PI / 6)
    harness.joints['left-scapula']?.set(-0.12, 1.17, 0).applyQuaternion(twistQ)
    harness.joints['right-scapula']?.set(0.12, 1.17, 0).applyQuaternion(twistQ)

    harness.joints['left-foot-ankle']?.set(-0.12, 0.12, -0.28)
    harness.joints['left-foot-ball']?.set(-0.12, 0.12, -0.43)
    harness.joints['left-lower-leg']?.set(-0.12, 0.42, -0.35)
    harness.joints['left-arm-lower']?.set(-0.35, 1.15, -0.25)

    const actionFrame = composite.sample(0.016)
    expect(actionFrame).not.toBeNull()
    if (!actionFrame) return
    applyFullBodyTracking(rig.vrm, actionFrame.trackers, { delta: 0.016 })

    expect(rig.bones.hips.position.y).toBeCloseTo(0.72)
    expect(rig.bones.leftLowerLeg.quaternion.angleTo(new Quaternion())).toBeGreaterThan(0.1)
    expect(rig.bones.chest.quaternion.angleTo(new Quaternion())).toBeGreaterThan(0.1)

    // 3. frame.body が null になると 3 点モードに戻り脚ボーンがリセットされる
    harness.setBodyEnabled(false)
    const fallbackFrame = composite.sample(0.016)
    expect(fallbackFrame).not.toBeNull()
    expect(fallbackFrame?.trackers.hips).toBeUndefined()
    expect(fallbackFrame?.trackers.leftFoot).toBeUndefined()
    if (!fallbackFrame) return
    applyFullBodyTracking(rig.vrm, fallbackFrame.trackers, { delta: 0.016 })

    expect(rig.bones.leftUpperLeg.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(rig.bones.leftLowerLeg.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)
  })
})
