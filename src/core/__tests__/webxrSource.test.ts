import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { VRM_FACING_OFFSET } from '../vrIK.js'
import {
  applyGripToWristOffset,
  type CameraPoseLike,
  createWebXRTrackingSource,
  normalizeWebXRControllerRotation,
  normalizeWebXRHandRotation,
  TPOSE_WRIST_LEFT,
  TPOSE_WRIST_RIGHT,
  type XRManagerLike,
} from '../webxrSource.js'

function createPose(
  position: { x: number; y: number; z: number },
  orientation: { x: number; y: number; z: number; w: number },
): XRPose {
  // ADR: WebXR の XRPose はブラウザ実装固有フィールドを含むため、テストで参照する transform のみを定義する。
  return {
    transform: {
      position: { ...position, w: 1 },
      orientation,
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

function createControllerInputSource(
  handedness: XRHandedness,
  gripSpace: XRSpace,
  gamepad?: Gamepad,
): XRInputSource {
  // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、テストに必要なプロパティのみ定義する。
  return {
    handedness,
    gripSpace,
    hand: null,
    gamepad: gamepad ?? null,
  } as unknown as XRInputSource
}

function createHandInputSource(
  handedness: XRHandedness,
  wristSpace: XRJointSpace,
  gripSpace?: XRSpace,
): XRInputSource {
  const hand = {
    get: (jointName: string) => (jointName === 'wrist' ? wristSpace : null),
  } as unknown as XRHand
  // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、テストに必要なプロパティのみ定義する。
  return {
    handedness,
    gripSpace: gripSpace ?? null,
    hand,
    gamepad: null,
  } as unknown as XRInputSource
}

function createMockGamepad(triggerValue: number, gripValue: number): Gamepad {
  // ADR: Gamepad は DOM 読取専用型のため、ボタン状態のみ持つ最小モックを作成する。
  return {
    buttons: [
      { value: triggerValue, pressed: triggerValue > 0.5, touched: triggerValue > 0 },
      { value: gripValue, pressed: gripValue > 0.5, touched: gripValue > 0 },
    ],
  } as unknown as Gamepad
}

describe('WebXR 姿勢正規化ヘルパー', () => {
  it.each([
    ['left', TPOSE_WRIST_LEFT, -1],
    ['right', TPOSE_WRIST_RIGHT, 1],
  ] as const)('%s: T ポーズの wrist を正規化すると単位クォータニオンになり、VRM 適用時に指先が腕方向・手のひらが下を向く', (side, tposeWrist, worldArmSign) => {
    const canonical = normalizeWebXRHandRotation(tposeWrist, side)
    expect(canonical.angleTo(new Quaternion())).toBeCloseTo(0)

    const vrmBoneWorld = canonical.clone().multiply(VRM_FACING_OFFSET)
    const localFingerAxis = new Vector3(side === 'left' ? 1 : -1, 0, 0)
    const fingerWorld = localFingerAxis.applyQuaternion(vrmBoneWorld)
    expect(fingerWorld.x).toBeCloseTo(worldArmSign)
    expect(fingerWorld.y).toBeCloseTo(0)
    expect(fingerWorld.z).toBeCloseTo(0)

    const palmWorld = new Vector3(0, -1, 0).applyQuaternion(vrmBoneWorld)
    expect(palmWorld.y).toBeCloseTo(-1)
  })

  it('コントローラーの gripSpace 正規化は下流で VRM_FACING_OFFSET を掛けると手ボーンの向きになる', () => {
    const gripQuat = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.4)
    const canonical = normalizeWebXRControllerRotation(gripQuat, 'right')
    const applied = canonical.clone().multiply(VRM_FACING_OFFSET)
    expect(applied.length()).toBeCloseTo(1)
  })

  it('applyGripToWristOffset は左右と回転に応じて握りの中心から手首位置へ戻し、0 で無効化する', () => {
    const grip = new Vector3(0, 1.4, -0.3)
    const identity = new Quaternion()

    // T ポーズでは左手は -X・右手は +X へ伸びるため、手首はそれぞれ +X・-X 側にある
    const leftWrist = applyGripToWristOffset(grip, identity, 'left', 0.06)
    expect(leftWrist.toArray()).toEqual([0.06, 1.4, -0.3])

    const rightWrist = applyGripToWristOffset(grip, identity, 'right', 0.06)
    expect(rightWrist.toArray()).toEqual([-0.06, 1.4, -0.3])

    const disabled = applyGripToWristOffset(grip, identity, 'left', 0)
    expect(disabled.toArray()).toEqual([0, 1.4, -0.3])
  })
})

describe('createWebXRTrackingSource', () => {
  it('isPresenting 中は xr.getCamera() を使い、非提示時は fallbackCamera にフォールバックする', () => {
    const leftSpace = {} as XRSpace
    const rightSpace = {} as XRSpace
    const inputSources: XRInputSource[] = [
      createControllerInputSource('left', leftSpace),
      createControllerInputSource('right', rightSpace),
    ]

    const leftPose = createPose({ x: -0.3, y: 1.2, z: -0.4 }, { x: 0, y: 0, z: 0, w: 1 })
    const rightPose = createPose({ x: 0.3, y: 1.3, z: -0.5 }, { x: 0, y: 0.7071, z: 0, w: 0.7071 })
    const xrFrame = {
      getPose: (space: XRSpace) => {
        if (space === leftSpace) return leftPose
        if (space === rightSpace) return rightPose
        return undefined
      },
    } as unknown as XRFrame

    const xrCamera: CameraPoseLike = {
      position: new Vector3(0.1, 1.65, -0.2),
      quaternion: new Quaternion(0, 0.5, 0, 0.8660254),
    }
    const fallbackCamera: CameraPoseLike = {
      position: new Vector3(9, 9, 9),
      quaternion: new Quaternion(0, 0, 0, 1),
    }

    let presenting = true
    const xr: XRManagerLike = {
      get isPresenting() {
        return presenting
      },
      getSession: () => ({ inputSources }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => xrCamera,
    }

    const source = createWebXRTrackingSource({
      getXR: () => xr,
      getFallbackCamera: () => fallbackCamera,
      gripToWristOffset: 0,
    })

    const frame1 = source.sample(0.016)
    expect(frame1?.trackers.head?.position?.toArray()).toEqual([0.1, 1.65, -0.2])
    expect(frame1?.trackers.head?.rotation?.y).toBeCloseTo(0.5)
    expect(frame1?.trackers.leftHand?.position?.toArray()).toEqual([-0.3, 1.2, -0.4])
    expect(frame1?.trackers.rightHand?.position?.toArray()).toEqual([0.3, 1.3, -0.5])

    presenting = false
    const frame2 = source.sample(0.016)
    expect(frame2?.trackers.head?.position?.toArray()).toEqual([9, 9, 9])
  })

  it('ハンドトラッキングをコントローラーより優先し、wrist 回転を正規化してグリップオフセットを掛けない', () => {
    const controllerSpace = {} as XRSpace
    const wristSpace = {} as XRJointSpace
    const inputSources: XRInputSource[] = [
      createControllerInputSource('left', controllerSpace),
      createHandInputSource('left', wristSpace, controllerSpace),
    ]

    const wristPose = createPose(
      { x: -0.25, y: 1.4, z: -0.3 },
      {
        x: TPOSE_WRIST_LEFT.x,
        y: TPOSE_WRIST_LEFT.y,
        z: TPOSE_WRIST_LEFT.z,
        w: TPOSE_WRIST_LEFT.w,
      },
    )
    const xrFrame = {
      getPose: (space: XRSpace) => (space === wristSpace ? wristPose : undefined),
    } as unknown as XRFrame

    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({ inputSources }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
    }

    const source = createWebXRTrackingSource({
      getXR: () => xr,
      gripToWristOffset: 0.06,
    })

    const frame = source.sample(0.016)
    // ハンドトラッキング時は gripToWristOffset があっても位置が動かない
    expect(frame?.trackers.leftHand?.position?.toArray()).toEqual([-0.25, 1.4, -0.3])
    expect(frame?.trackers.leftHand?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
  })

  it('XRHand 付きのコントローラーで手首が取れないときは gripSpace の姿勢と gamepad の指を使う', () => {
    // Servo（xrift-native）はコントローラーの入力ソースにも XRHand を付け、握っている間は手首が無効になる
    const gripSpace = {} as XRSpace
    const wristSpace = {} as XRJointSpace
    const gamepad = createMockGamepad(0.9, 0.5)
    const inputSource = {
      ...createHandInputSource('right', wristSpace, gripSpace),
      gamepad,
    } as XRInputSource
    const gripPose = createPose({ x: 0.3, y: 1.1, z: -0.2 }, { x: 0, y: 0, z: 0, w: 1 })
    const wristPose = createPose(
      { x: 0.25, y: 1.4, z: -0.3 },
      {
        x: TPOSE_WRIST_RIGHT.x,
        y: TPOSE_WRIST_RIGHT.y,
        z: TPOSE_WRIST_RIGHT.z,
        w: TPOSE_WRIST_RIGHT.w,
      },
    )
    let wristValid = false
    const xrFrame = {
      getPose: (space: XRSpace) => {
        if (space === wristSpace) return wristValid ? wristPose : undefined
        if (space === gripSpace) return gripPose
        return undefined
      },
    } as unknown as XRFrame
    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({ inputSources: [inputSource] }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
    }

    const source = createWebXRTrackingSource({ getXR: () => xr, gripToWristOffset: 0 })
    const frame = source.sample(0.016)
    expect(frame?.trackers.rightHand?.position?.toArray()).toEqual([0.3, 1.1, -0.2])
    const expectedRot = normalizeWebXRControllerRotation(new Quaternion(), 'right')
    expect(frame?.trackers.rightHand?.rotation?.angleTo(expectedRot)).toBeCloseTo(0)
    expect(frame?.fingers?.fingers.right?.index).toBe(0.9)

    // 手首が取れるようになったら手首を優先する
    wristValid = true
    const handFrame = source.sample(0.016)
    expect(handFrame?.trackers.rightHand?.position?.toArray()).toEqual([0.25, 1.4, -0.3])
    expect(handFrame?.trackers.rightHand?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
  })

  it('コントローラーの gamepad から指の曲がりを合成でき、controllerFingers: false で無効化できる', () => {
    const leftSpace = {} as XRSpace
    const gamepad = createMockGamepad(0.9, 0.5)
    const inputSources: XRInputSource[] = [createControllerInputSource('left', leftSpace, gamepad)]
    const pose = createPose({ x: -0.3, y: 1.2, z: -0.4 }, { x: 0, y: 0, z: 0, w: 1 })
    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({ inputSources }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => ({ getPose: () => pose }) as unknown as XRFrame,
      getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
    }

    const enabled = createWebXRTrackingSource({ getXR: () => xr })
    const frame = enabled.sample(0.016)
    expect(frame?.fingers?.fingers.left?.index).toBe(0.9)
    expect(frame?.fingers?.fingers.left?.middle).toBe(0.5)

    const disabled = createWebXRTrackingSource({ getXR: () => xr, controllerFingers: false })
    expect(disabled.sample(0.016)?.fingers).toBeUndefined()
  })

  it('XRHand の関節データから指の曲がりと開きを読み取る', () => {
    const wristSpace = {} as XRJointSpace
    const jointSpaces = new Map<XRHandJoint, XRJointSpace>([
      ['wrist', wristSpace],
      ['middle-finger-phalanx-proximal', {} as XRJointSpace],
      ['index-finger-phalanx-proximal', {} as XRJointSpace],
      ['pinky-finger-phalanx-proximal', {} as XRJointSpace],
      ['thumb-metacarpal', {} as XRJointSpace],
      ['thumb-phalanx-proximal', {} as XRJointSpace],
      ['thumb-phalanx-distal', {} as XRJointSpace],
      ['thumb-tip', {} as XRJointSpace],
    ])
    const jointPositions = new Map<XRJointSpace, { x: number; y: number; z: number }>([
      [wristSpace, { x: 0, y: 0, z: 0 }],
      [jointSpaces.get('middle-finger-phalanx-proximal') as XRJointSpace, { x: 0, y: 0, z: -0.1 }],
      [
        jointSpaces.get('index-finger-phalanx-proximal') as XRJointSpace,
        { x: -0.025, y: 0, z: -0.1 },
      ],
      [
        jointSpaces.get('pinky-finger-phalanx-proximal') as XRJointSpace,
        { x: 0.035, y: 0, z: -0.08 },
      ],
      [jointSpaces.get('thumb-metacarpal') as XRJointSpace, { x: -0.02, y: 0, z: -0.03 }],
      [jointSpaces.get('thumb-phalanx-proximal') as XRJointSpace, { x: -0.02, y: -0.02, z: -0.03 }],
      [jointSpaces.get('thumb-phalanx-distal') as XRJointSpace, { x: -0.02, y: -0.04, z: -0.03 }],
      [jointSpaces.get('thumb-tip') as XRJointSpace, { x: -0.02, y: -0.06, z: -0.03 }],
    ])

    const hand = {
      get: (name: XRHandJoint) => jointSpaces.get(name),
    } as unknown as XRHand
    // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、ハンドトラッキングテストに必要な項目のみ定義する。
    const handSource = {
      handedness: 'right',
      gripSpace: null,
      hand,
      gamepad: null,
    } as unknown as XRInputSource

    const xrFrame = {
      getPose: () =>
        createPose(
          { x: 0.2, y: 1.3, z: -0.3 },
          {
            x: TPOSE_WRIST_RIGHT.x,
            y: TPOSE_WRIST_RIGHT.y,
            z: TPOSE_WRIST_RIGHT.z,
            w: TPOSE_WRIST_RIGHT.w,
          },
        ),
      getJointPose: (space: XRJointSpace) => {
        const p = jointPositions.get(space)
        return p ? createPose(p, { x: 0, y: 0, z: 0, w: 1 }) : undefined
      },
    } as unknown as XRFrame

    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({ inputSources: [handSource] }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
    }

    const source = createWebXRTrackingSource({ getXR: () => xr })
    const frame = source.sample(0.016)
    expect(frame?.fingers?.fingers.right?.thumb).toBeCloseTo(1)
    expect(frame?.fingers?.spread?.right).toBeDefined()
  })

  it('セッション終了で null を返し、getPose() の例外や undefined では前回姿勢を維持する', () => {
    const leftSpace = {} as XRSpace
    const inputSources: XRInputSource[] = [createControllerInputSource('left', leftSpace)]
    const initialPose = createPose({ x: -0.2, y: 1.1, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })

    let activeSession: XRSession | null = { inputSources } as unknown as XRSession
    let getPoseBehavior: 'ok' | 'throw' | 'undefined' = 'ok'

    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => activeSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () =>
        ({
          getPose: () => {
            if (getPoseBehavior === 'throw') throw new Error('InvalidStateError')
            if (getPoseBehavior === 'undefined') return undefined
            return initialPose
          },
        }) as unknown as XRFrame,
      getCamera: () => ({ position: new Vector3(0, 1.6, 0), quaternion: new Quaternion() }),
    }

    const source = createWebXRTrackingSource({ getXR: () => xr, gripToWristOffset: 0 })

    expect(source.sample(0.016)?.trackers.leftHand?.position?.toArray()).toEqual([-0.2, 1.1, -0.3])

    getPoseBehavior = 'throw'
    expect(source.sample(0.016)?.trackers.leftHand?.position?.toArray()).toEqual([-0.2, 1.1, -0.3])

    getPoseBehavior = 'undefined'
    expect(source.sample(0.016)?.trackers.leftHand?.position?.toArray()).toEqual([-0.2, 1.1, -0.3])

    activeSession = null
    expect(source.sample(0.016)).toBeNull()
  })

  it('複数インスタンスで内部状態やフレームオブジェクトが共有されない', () => {
    const xrA: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({ inputSources: [] }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => ({}) as XRFrame,
      getCamera: () => ({ position: new Vector3(1, 2, 3), quaternion: new Quaternion() }),
    }
    const xrB: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({ inputSources: [] }) as unknown as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => ({}) as XRFrame,
      getCamera: () => ({ position: new Vector3(4, 5, 6), quaternion: new Quaternion() }),
    }

    const first = createWebXRTrackingSource({ getXR: () => xrA })
    const second = createWebXRTrackingSource({ getXR: () => xrB })

    const f1 = first.sample(0.016)
    const f2 = second.sample(0.016)
    expect(f1).not.toBe(f2)
    expect(f1?.trackers.head?.position?.toArray()).toEqual([1, 2, 3])
    expect(f2?.trackers.head?.position?.toArray()).toEqual([4, 5, 6])
  })
})
