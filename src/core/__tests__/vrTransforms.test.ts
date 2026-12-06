import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { type CameraPoseLike, createVRTransformsUpdater, type XRManagerLike } from '../vrTransforms'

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

function createControllerInputSource(gripSpace: XRSpace): XRInputSource {
  // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、必要なプロパティだけを持つモックを作成する。
  return {
    gripSpace,
    hand: null,
  } as unknown as XRInputSource
}

function createHandInputSource(wristSpace: XRJointSpace, gripSpace?: XRSpace): XRInputSource {
  const hand = {
    get: (jointName: string) => (jointName === 'wrist' ? wristSpace : null),
  } as unknown as XRHand
  // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、必要なプロパティだけを持つモックを作成する。
  return {
    gripSpace: gripSpace ?? null,
    hand,
  } as unknown as XRInputSource
}

describe('createVRTransformsUpdater', () => {
  it('isPresenting 中は xr.getCamera() を使い、非提示時は fallbackCamera にフォールバックする', () => {
    const updater = createVRTransformsUpdater()
    const leftSpace = {} as XRSpace
    const rightSpace = {} as XRSpace
    const leftInput = createControllerInputSource(leftSpace)
    const rightInput = createControllerInputSource(rightSpace)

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
      getSession: () => ({}) as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => xrCamera,
    }

    updater.update(xr, fallbackCamera, leftInput, rightInput)

    expect(updater.transforms.leftController?.isHandTracking).toBe(false)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.3, 1.2, -0.4])
    expect(updater.transforms.rightController?.position.toArray()).toEqual([0.3, 1.3, -0.5])
    expect(updater.transforms.hmd?.position.toArray()).toEqual([0.1, 1.65, -0.2])
    expect(updater.transforms.hmd?.rotation.y).toBeCloseTo(0.5)

    presenting = false
    updater.update(xr, fallbackCamera, leftInput, rightInput)
    expect(updater.transforms.hmd?.position.toArray()).toEqual([9, 9, 9])
  })

  it('ハンドトラッキング入力では wrist ジョイントを使い、コントローラーとの切り替え時に同一インスタンス上で isHandTracking を更新する', () => {
    const updater = createVRTransformsUpdater()
    const controllerSpace = {} as XRSpace
    const wristSpace = {} as XRJointSpace
    const controllerInput = createControllerInputSource(controllerSpace)
    const handInput = createHandInputSource(wristSpace)

    const controllerPose = createPose({ x: -0.2, y: 1.0, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    const wristPose = createPose({ x: -0.25, y: 1.4, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    const xrFrame = {
      getPose: (space: XRSpace) => {
        if (space === controllerSpace) return controllerPose
        if (space === wristSpace) return wristPose
        return undefined
      },
    } as unknown as XRFrame

    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({}) as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
    }
    const fallbackCamera: CameraPoseLike = {
      position: new Vector3(),
      quaternion: new Quaternion(),
    }

    updater.update(xr, fallbackCamera, controllerInput, undefined)
    const firstTransform = updater.transforms.leftController
    expect(firstTransform?.isHandTracking).toBe(false)
    expect(firstTransform?.position.toArray()).toEqual([-0.2, 1.0, -0.3])

    updater.update(xr, fallbackCamera, handInput, undefined)
    expect(updater.transforms.leftController).toBe(firstTransform)
    expect(updater.transforms.leftController?.isHandTracking).toBe(true)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.25, 1.4, -0.3])
    expect(updater.transforms.rightController).toBeNull()
  })

  it('getSession() が null になると transforms の全フィールドを null に戻す', () => {
    const updater = createVRTransformsUpdater()
    const leftSpace = {} as XRSpace
    const leftInput = createControllerInputSource(leftSpace)
    const leftPose = createPose({ x: -0.2, y: 1.1, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })

    let activeSession: XRSession | null = {} as XRSession
    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => activeSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => ({ getPose: () => leftPose }) as unknown as XRFrame,
      getCamera: () => ({ position: new Vector3(0, 1.6, 0), quaternion: new Quaternion() }),
    }
    const fallbackCamera: CameraPoseLike = {
      position: new Vector3(),
      quaternion: new Quaternion(),
    }

    updater.update(xr, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.leftController).not.toBeNull()
    expect(updater.transforms.hmd).not.toBeNull()

    activeSession = null
    updater.update(xr, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.leftController).toBeNull()
    expect(updater.transforms.rightController).toBeNull()
    expect(updater.transforms.hmd).toBeNull()
  })

  it('xr・referenceSpace・frame が欠損しているときは安全にスキップする', () => {
    const updater = createVRTransformsUpdater()
    const leftSpace = {} as XRSpace
    const leftInput = createControllerInputSource(leftSpace)
    const leftPose = createPose({ x: -0.2, y: 1.1, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    const fallbackCamera: CameraPoseLike = {
      position: new Vector3(),
      quaternion: new Quaternion(),
    }

    updater.update(null, fallbackCamera, leftInput, undefined)
    updater.update(undefined, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.hmd).toBeNull()

    let referenceSpace: XRReferenceSpace | null = {} as XRReferenceSpace
    let frame: XRFrame | null = { getPose: () => leftPose } as unknown as XRFrame
    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({}) as XRSession,
      getReferenceSpace: () => referenceSpace,
      getFrame: () => frame,
      getCamera: () => ({ position: new Vector3(0, 1.6, 0), quaternion: new Quaternion() }),
    }

    updater.update(xr, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.2, 1.1, -0.3])

    referenceSpace = null
    updater.update(xr, fallbackCamera, undefined, undefined)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.2, 1.1, -0.3])

    referenceSpace = {} as XRReferenceSpace
    frame = null
    updater.update(xr, fallbackCamera, undefined, undefined)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.2, 1.1, -0.3])
  })

  it('frame.getPose() が例外を投げた場合や undefined を返した場合は直前の姿勢を維持する', () => {
    const updater = createVRTransformsUpdater()
    const leftSpace = {} as XRSpace
    const leftInput = createControllerInputSource(leftSpace)
    const initialPose = createPose({ x: -0.2, y: 1.1, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    const fallbackCamera: CameraPoseLike = {
      position: new Vector3(),
      quaternion: new Quaternion(),
    }

    let getPoseBehavior: 'ok' | 'throw' | 'undefined' = 'ok'
    const xr: XRManagerLike = {
      isPresenting: true,
      getSession: () => ({}) as XRSession,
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

    updater.update(xr, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.2, 1.1, -0.3])

    getPoseBehavior = 'throw'
    updater.update(xr, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.2, 1.1, -0.3])

    getPoseBehavior = 'undefined'
    updater.update(xr, fallbackCamera, leftInput, undefined)
    expect(updater.transforms.leftController?.position.toArray()).toEqual([-0.2, 1.1, -0.3])
  })

  it('複数インスタンスで transforms オブジェクトが共有されない', () => {
    const first = createVRTransformsUpdater()
    const second = createVRTransformsUpdater()

    expect(first.transforms).not.toBe(second.transforms)
  })
})
