// @vitest-environment jsdom

import type { RenderCallback } from '@react-three/fiber'
import { act, createElement, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Quaternion, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VRTransforms } from '../../core/types.js'

interface RegisteredFrame {
  callback: RenderCallback
  renderPriority: number | undefined
}

interface MockInputState {
  inputSource: XRInputSource
}

const registeredFrames: RegisteredFrame[] = []
const inputStates = new Map<string, MockInputState | undefined>()

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: RenderCallback, renderPriority?: number) => {
    registeredFrames.push({ callback, renderPriority })
  },
}))

vi.mock('@react-three/xr', () => ({
  useXRInputSourceState: (type: string, handedness: string) =>
    inputStates.get(`${type}:${handedness}`),
}))

import { useVRControllerPositions } from '../useVRControllerPositions.js'

interface MockXRManager {
  isPresenting: boolean
  getSession: () => XRSession | null
  getReferenceSpace: () => XRReferenceSpace | null
  getFrame: () => XRFrame | null
  getCamera: () => { position: Vector3; quaternion: Quaternion }
}

interface MockFrameState {
  gl?: { xr: MockXRManager } | null
  renderer?: { xr: MockXRManager } | null
  camera: { position: Vector3; quaternion: Quaternion }
}

/**
 * テスト用の最小限な R3F FrameState モックで登録済み useFrame コールバックを実行する。
 */
function invokeFrame(entry: RegisteredFrame, state: MockFrameState, delta = 0.016): void {
  // ADR: R3F の RootState は多数の内部プロパティを持つため、フックが参照する gl/renderer/camera のみを
  // 持つモックから境界で型変換して渡す。
  entry.callback(state as unknown as Parameters<RenderCallback>[0], delta)
}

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

function Harness({ onMount }: { onMount: (ref: RefObject<VRTransforms>) => void }) {
  const ref = useVRControllerPositions()
  onMount(ref)
  return null
}

describe('useVRControllerPositions', () => {
  const mountedRoots: Root[] = []

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    registeredFrames.length = 0
    inputStates.clear()
  })

  afterEach(() => {
    for (const root of mountedRoots) {
      act(() => {
        root.unmount()
      })
    }
    mountedRoots.length = 0
    document.body.innerHTML = ''
  })

  function mountHook(): { ref: RefObject<VRTransforms>; frame: RegisteredFrame } {
    let captured: RefObject<VRTransforms> | null = null
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)

    act(() => {
      root.render(
        createElement(Harness, {
          onMount: (ref) => {
            captured = ref
          },
        }),
      )
    })

    if (!captured) throw new Error('useVRControllerPositions の ref が取得できませんでした')
    const frame = registeredFrames[registeredFrames.length - 1]
    if (!frame) throw new Error('useFrame が登録されていません')
    return { ref: captured, frame }
  }

  it('R3F v9 状態（gl.xr のみ）でコントローラーと HMD の姿勢を更新し、isPresenting に応じてカメラを切り替える', () => {
    const leftSpace = {} as XRSpace
    const rightSpace = {} as XRSpace
    inputStates.set('controller:left', { inputSource: createControllerInputSource(leftSpace) })
    inputStates.set('controller:right', { inputSource: createControllerInputSource(rightSpace) })

    const { ref, frame } = mountHook()
    expect(frame.renderPriority).toBeUndefined()

    const leftPose = createPose({ x: -0.3, y: 1.2, z: -0.4 }, { x: 0, y: 0, z: 0, w: 1 })
    const rightPose = createPose({ x: 0.3, y: 1.3, z: -0.5 }, { x: 0, y: 0.7071, z: 0, w: 0.7071 })
    const xrFrame = {
      getPose: (space: XRSpace) => {
        if (space === leftSpace) return leftPose
        if (space === rightSpace) return rightPose
        return undefined
      },
    } as unknown as XRFrame

    const xrCamera = {
      position: new Vector3(0.1, 1.65, -0.2),
      quaternion: new Quaternion(0, 0.5, 0, 0.8660254),
    }
    const stateCamera = {
      position: new Vector3(9, 9, 9),
      quaternion: new Quaternion(0, 0, 0, 1),
    }

    const xrManager: MockXRManager = {
      isPresenting: true,
      getSession: () => ({}) as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => xrCamera,
    }

    invokeFrame(frame, {
      gl: { xr: xrManager },
      camera: stateCamera,
    })

    expect(ref.current.leftController?.isHandTracking).toBe(false)
    expect(ref.current.leftController?.position.toArray()).toEqual([-0.3, 1.2, -0.4])
    expect(ref.current.rightController?.position.toArray()).toEqual([0.3, 1.3, -0.5])
    // isPresenting 中は state.camera ではなく gl.xr.getCamera() の姿勢を読む
    expect(ref.current.hmd?.position.toArray()).toEqual([0.1, 1.65, -0.2])
    expect(ref.current.hmd?.rotation.y).toBeCloseTo(0.5)

    // isPresenting が false のときは state.camera にフォールバックする
    xrManager.isPresenting = false
    invokeFrame(frame, {
      gl: { xr: xrManager },
      camera: stateCamera,
    })
    expect(ref.current.hmd?.position.toArray()).toEqual([9, 9, 9])
  })

  it('state.gl が null の R3F v10 WebGPU 状態でも renderer.xr からコントローラーと HMD の姿勢を更新する', () => {
    const leftSpace = {} as XRSpace
    const rightSpace = {} as XRSpace
    inputStates.set('controller:left', { inputSource: createControllerInputSource(leftSpace) })
    inputStates.set('controller:right', { inputSource: createControllerInputSource(rightSpace) })

    const { ref, frame } = mountHook()

    const leftPose = createPose({ x: -0.3, y: 1.2, z: -0.4 }, { x: 0, y: 0, z: 0, w: 1 })
    const rightPose = createPose({ x: 0.3, y: 1.3, z: -0.5 }, { x: 0, y: 0.7071, z: 0, w: 0.7071 })
    const xrFrame = {
      getPose: (space: XRSpace) => {
        if (space === leftSpace) return leftPose
        if (space === rightSpace) return rightPose
        return undefined
      },
    } as unknown as XRFrame

    const xrCamera = {
      position: new Vector3(0.1, 1.65, -0.2),
      quaternion: new Quaternion(0, 0.5, 0, 0.8660254),
    }
    const stateCamera = {
      position: new Vector3(9, 9, 9),
      quaternion: new Quaternion(0, 0, 0, 1),
    }

    const xrManager: MockXRManager = {
      isPresenting: true,
      getSession: () => ({}) as XRSession,
      getReferenceSpace: () => ({}) as XRReferenceSpace,
      getFrame: () => xrFrame,
      getCamera: () => xrCamera,
    }

    invokeFrame(frame, {
      gl: null,
      renderer: { xr: xrManager },
      camera: stateCamera,
    })

    expect(ref.current.leftController?.isHandTracking).toBe(false)
    expect(ref.current.leftController?.position.toArray()).toEqual([-0.3, 1.2, -0.4])
    expect(ref.current.rightController?.position.toArray()).toEqual([0.3, 1.3, -0.5])
    expect(ref.current.hmd?.position.toArray()).toEqual([0.1, 1.65, -0.2])
    expect(ref.current.hmd?.rotation.y).toBeCloseTo(0.5)
  })

  it('同じ側にハンドトラッキングとコントローラーがある場合はハンドトラッキングを優先する', () => {
    const controllerSpace = {} as XRSpace
    const wristSpace = {} as XRJointSpace
    inputStates.set('controller:left', {
      inputSource: createControllerInputSource(controllerSpace),
    })
    inputStates.set('hand:left', { inputSource: createHandInputSource(wristSpace) })

    const { ref, frame } = mountHook()

    const wristPose = createPose({ x: -0.25, y: 1.4, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    const xrFrame = {
      getPose: (space: XRSpace) => (space === wristSpace ? wristPose : undefined),
    } as unknown as XRFrame

    invokeFrame(frame, {
      gl: {
        xr: {
          isPresenting: true,
          getSession: () => ({}) as XRSession,
          getReferenceSpace: () => ({}) as XRReferenceSpace,
          getFrame: () => xrFrame,
          getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
        },
      },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    })

    expect(ref.current.leftController?.isHandTracking).toBe(true)
    expect(ref.current.leftController?.position.toArray()).toEqual([-0.25, 1.4, -0.3])
    expect(ref.current.rightController).toBeNull()
  })

  it('XR セッションが終了して getSession() が null になると transformsRef.current の全項目を null に戻す', () => {
    const leftSpace = {} as XRSpace
    inputStates.set('controller:left', { inputSource: createControllerInputSource(leftSpace) })

    const { ref, frame } = mountHook()

    const leftPose = createPose({ x: -0.2, y: 1.1, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    let activeSession: XRSession | null = {} as XRSession
    const xrFrame = {
      getPose: () => leftPose,
    } as unknown as XRFrame

    const state: MockFrameState = {
      gl: {
        xr: {
          isPresenting: true,
          getSession: () => activeSession,
          getReferenceSpace: () => ({}) as XRReferenceSpace,
          getFrame: () => xrFrame,
          getCamera: () => ({ position: new Vector3(0, 1.6, 0), quaternion: new Quaternion() }),
        },
      },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    }

    invokeFrame(frame, state)
    expect(ref.current.leftController).not.toBeNull()
    expect(ref.current.hmd).not.toBeNull()

    activeSession = null
    invokeFrame(frame, state)
    expect(ref.current.leftController).toBeNull()
    expect(ref.current.rightController).toBeNull()
    expect(ref.current.hmd).toBeNull()
  })

  it('複数インスタンスで transformsRef.current が共有されない', () => {
    const first = mountHook()
    const second = mountHook()

    expect(first.ref.current).not.toBe(second.ref.current)
  })
})
