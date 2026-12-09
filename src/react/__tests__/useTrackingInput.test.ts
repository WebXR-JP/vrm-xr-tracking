// @vitest-environment jsdom

import type { FrameNextCallback, UseFrameNextOptions } from '@react-three/fiber/extension'
import { act, createElement, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Quaternion, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTrackerSource } from '../../core/trackerSource.js'
import type { TrackingFrame } from '../../core/types.js'
import type {
  WebXRBodyJoint,
  WebXRBodyTrackerRole,
  XRBodyLike,
  XRBodySpaceLike,
} from '../../core/webxrBodySource.js'
import { TPOSE_WRIST_LEFT } from '../../core/webxrSource.js'

interface RegisteredFrame {
  callback: FrameNextCallback
  options: number | UseFrameNextOptions | undefined
}

const registeredFrames: RegisteredFrame[] = []

vi.mock('@react-three/fiber/extension', () => ({
  useFrame: (callback: FrameNextCallback, options?: number | UseFrameNextOptions) => {
    registeredFrames.push({ callback, options })
  },
}))

import {
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
} from '../useTrackingInput.js'

interface MockXRManager {
  isPresenting: boolean
  getSession: () => XRSession | null
  getReferenceSpace: () => XRReferenceSpace | null
  getFrame: () => XRFrame | null
  getCamera: () => { position: Vector3; quaternion: Quaternion }
}

interface MockFrameState {
  gl: null
  renderer: { xr: MockXRManager }
  camera: { position: Vector3; quaternion: Quaternion }
}

function invokeRegisteredFrames(
  frames: readonly RegisteredFrame[],
  state: MockFrameState,
  delta = 0.016,
): void {
  // ADR: R3F の RootState は多数の内部プロパティを持つため、フックが参照する renderer/camera のみを持つモックから境界で型変換する。
  const typedState = state as unknown as Parameters<FrameNextCallback>[0]
  for (const entry of frames) {
    entry.callback(typedState, delta)
  }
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

function createControllerInputSource(handedness: XRHandedness, gripSpace: XRSpace): XRInputSource {
  // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、必要なプロパティのみ定義する。
  return {
    handedness,
    gripSpace,
    hand: null,
    gamepad: null,
  } as unknown as XRInputSource
}

function createHandInputSource(handedness: XRHandedness, wristSpace: XRJointSpace): XRInputSource {
  const hand = {
    get: (jointName: string) => (jointName === 'wrist' ? wristSpace : null),
  } as unknown as XRHand
  // ADR: WebXR の XRInputSource は読取専用 DOM 型のため、必要なプロパティのみ定義する。
  return {
    handedness,
    gripSpace: null,
    hand,
    gamepad: null,
  } as unknown as XRInputSource
}

interface HarnessProps {
  gripToWristOffset?: number
  extraSource?: ReturnType<typeof createTrackerSource>
  onMount: (ref: RefObject<TrackingFrame | null>) => void
}

function Harness({ gripToWristOffset, extraSource, onMount }: HarnessProps) {
  const webxr = useWebXRTrackingSource({ gripToWristOffset })
  const ref = useTrackingInput(extraSource ? [webxr, extraSource] : [webxr])
  onMount(ref)
  return null
}

describe('useWebXRTrackingSource と useTrackingInput', () => {
  const mountedRoots: Root[] = []

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    registeredFrames.length = 0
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

  function mountHook(props: Omit<HarnessProps, 'onMount'> = {}) {
    let captured: RefObject<TrackingFrame | null> | null = null
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)

    const startIndex = registeredFrames.length
    const renderWith = (nextProps: Omit<HarnessProps, 'onMount'>) => {
      act(() => {
        root.render(
          createElement(Harness, {
            ...nextProps,
            onMount: (ref) => {
              captured = ref
            },
          }),
        )
      })
    }

    renderWith(props)
    if (!captured) throw new Error('useTrackingInput の ref が取得できませんでした')
    const frames = registeredFrames.slice(startIndex)
    return {
      ref: captured as RefObject<TrackingFrame | null>,
      frames,
      rerender: renderWith,
    }
  }

  it('useWebXRTrackingSource と useTrackingInput がどちらも input フェーズで登録される', () => {
    const { frames } = mountHook()
    expect(frames).toHaveLength(2)
    expect(frames[0].options).toEqual({ phase: 'input' })
    expect(frames[1].options).toEqual({ phase: 'input' })
  })

  it('state.gl が null の R3F v10 WebGPU 状態で WebXR と外部 FBT トラッカーをハイブリッド合成する', () => {
    const fbtSource = createTrackerSource({ id: 'slimevr' })
    fbtSource.setTracker('hips', new Vector3(0, 0.95, 0), new Quaternion())
    fbtSource.setTracker('leftFoot', new Vector3(-0.12, 0.05, 0), new Quaternion())

    const { ref, frames } = mountHook({ gripToWristOffset: 0, extraSource: fbtSource })

    const wristSpace = {} as XRJointSpace
    const leftHandInput = createHandInputSource('left', wristSpace)
    const rightSpace = {} as XRSpace
    const rightControllerInput = createControllerInputSource('right', rightSpace)

    const wristPose = createPose(
      { x: -0.25, y: 1.4, z: -0.3 },
      {
        x: TPOSE_WRIST_LEFT.x,
        y: TPOSE_WRIST_LEFT.y,
        z: TPOSE_WRIST_LEFT.z,
        w: TPOSE_WRIST_LEFT.w,
      },
    )
    const rightPose = createPose({ x: 0.3, y: 1.3, z: -0.5 }, { x: 0, y: 0, z: 0, w: 1 })
    const xrFrame = {
      getPose: (space: XRSpace) => {
        if (space === wristSpace) return wristPose
        if (space === rightSpace) return rightPose
        return undefined
      },
    } as unknown as XRFrame

    const xrCamera = {
      position: new Vector3(0.1, 1.65, -0.2),
      quaternion: new Quaternion(0, 0.5, 0, 0.8660254),
    }

    let activeSession: XRSession | null = {
      inputSources: [leftHandInput, rightControllerInput],
    } as unknown as XRSession

    const state: MockFrameState = {
      gl: null,
      renderer: {
        xr: {
          isPresenting: true,
          getSession: () => activeSession,
          getReferenceSpace: () => ({}) as XRReferenceSpace,
          getFrame: () => xrFrame,
          getCamera: () => xrCamera,
        },
      },
      camera: { position: new Vector3(9, 9, 9), quaternion: new Quaternion() },
    }

    invokeRegisteredFrames(frames, state)

    expect(ref.current?.trackers.head?.position?.toArray()).toEqual([0.1, 1.65, -0.2])
    expect(ref.current?.trackers.leftHand?.position?.toArray()).toEqual([-0.25, 1.4, -0.3])
    expect(ref.current?.trackers.leftHand?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
    expect(ref.current?.trackers.rightHand?.position?.toArray()).toEqual([0.3, 1.3, -0.5])
    expect(ref.current?.trackers.hips?.position?.toArray()).toEqual([0, 0.95, 0])
    expect(ref.current?.trackers.leftFoot?.position?.toArray()).toEqual([-0.12, 0.05, 0])

    // セッション終了後は WebXR の部位は消え、外部 FBT トラッカーだけが残る
    activeSession = null
    invokeRegisteredFrames(frames, state)
    expect(ref.current?.trackers.head).toBeUndefined()
    expect(ref.current?.trackers.leftHand).toBeUndefined()
    expect(ref.current?.trackers.hips?.position?.toArray()).toEqual([0, 0.95, 0])
  })

  it('gripToWristOffset を再レンダーで切り替えると即座に手首オフセットへ反映される', () => {
    const leftSpace = {} as XRSpace
    const inputSources = [createControllerInputSource('left', leftSpace)]
    // canonicalRot が単位クォータニオンにならないよう適当なコントローラー回転を与える
    const pose = createPose({ x: 0, y: 1.2, z: -0.3 }, { x: 0, y: 0, z: 0, w: 1 })
    const state: MockFrameState = {
      gl: null,
      renderer: {
        xr: {
          isPresenting: true,
          getSession: () => ({ inputSources }) as unknown as XRSession,
          getReferenceSpace: () => ({}) as XRReferenceSpace,
          getFrame: () => ({ getPose: () => pose }) as unknown as XRFrame,
          getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
        },
      },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    }

    const { ref, frames, rerender } = mountHook({ gripToWristOffset: 0 })
    invokeRegisteredFrames(frames, state)
    const noOffsetPos = ref.current?.trackers.leftHand?.position?.clone()
    expect(noOffsetPos?.toArray()).toEqual([0, 1.2, -0.3])

    rerender({ gripToWristOffset: 0.06 })
    invokeRegisteredFrames(frames, state)
    const withOffsetPos = ref.current?.trackers.leftHand?.position
    expect(withOffsetPos?.distanceTo(noOffsetPos as Vector3)).toBeCloseTo(0.06)
  })

  it('複数インスタンスでフレーム参照が共有されない', () => {
    const first = mountHook()
    const second = mountHook()
    expect(first.ref).not.toBe(second.ref)
  })
})

interface BodyHarnessProps {
  roles?: readonly WebXRBodyTrackerRole[]
  footPitchOffset?: number
  onMount: (ref: RefObject<TrackingFrame | null>) => void
}

function BodyHarness({ roles, footPitchOffset, onMount }: BodyHarnessProps) {
  const webxr = useWebXRTrackingSource({ gripToWristOffset: 0 })
  const body = useWebXRBodyTrackingSource({ roles, footPitchOffset })
  const ref = useTrackingInput([webxr, body])
  onMount(ref)
  return null
}

function createBodyJointMap(
  alpha = 0,
): Record<WebXRBodyJoint, { x: number; y: number; z: number }> {
  return {
    hips: { x: 0, y: 0.9, z: 0 },
    'spine-middle': { x: 0, y: 1.05, z: 0 },
    'spine-upper': { x: 0, y: 1.2, z: 0 },
    chest: { x: 0, y: 1.3, z: 0 },
    neck: { x: 0, y: 1.45, z: 0 },
    'left-shoulder': { x: -0.08, y: 1.38, z: 0 },
    'left-scapula': { x: -0.12, y: 1.35, z: 0 },
    'left-arm-upper': { x: -0.18, y: 1.38, z: 0 },
    'left-arm-lower': { x: -0.44, y: 1.38, z: 0 },
    'right-shoulder': { x: 0.08, y: 1.38, z: 0 },
    'right-scapula': { x: 0.12, y: 1.35, z: 0 },
    'right-arm-upper': { x: 0.18, y: 1.38, z: 0 },
    'right-arm-lower': { x: 0.44, y: 1.38, z: 0 },
    'left-upper-leg': { x: -0.1, y: 0.85, z: 0 },
    'left-lower-leg': { x: -0.1, y: 0.45, z: 0 },
    'left-foot-ankle': { x: -0.1, y: 0.08, z: 0 },
    'left-foot-ball': {
      x: -0.1,
      y: 0.08 - 0.15 * Math.sin(alpha),
      z: -0.15 * Math.cos(alpha),
    },
    'right-upper-leg': { x: 0.1, y: 0.85, z: 0 },
    'right-lower-leg': { x: 0.1, y: 0.45, z: 0 },
    'right-foot-ankle': { x: 0.1, y: 0.05, z: 0 },
    'right-foot-ball': { x: 0.1, y: 0.05, z: -0.15 },
  }
}

describe('useWebXRBodyTrackingSource', () => {
  const mountedRoots: Root[] = []

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    registeredFrames.length = 0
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

  function mountBodyHook(props: Omit<BodyHarnessProps, 'onMount'> = {}) {
    let captured: RefObject<TrackingFrame | null> | null = null
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)

    const startIndex = registeredFrames.length
    const renderWith = (nextProps: Omit<BodyHarnessProps, 'onMount'>) => {
      act(() => {
        root.render(
          createElement(BodyHarness, {
            ...nextProps,
            onMount: (ref) => {
              captured = ref
            },
          }),
        )
      })
    }

    renderWith(props)
    if (!captured) throw new Error('useTrackingInput の ref が取得できませんでした')
    const frames = registeredFrames.slice(startIndex)
    return {
      ref: captured as RefObject<TrackingFrame | null>,
      frames,
      rerender: renderWith,
    }
  }

  it('input フェーズで登録され、R3F v10 WebGPU 状態で useWebXRTrackingSource と 11 点合成される', () => {
    const { ref, frames } = mountBodyHook()
    expect(frames).toHaveLength(3)
    expect(frames[0].options).toEqual({ phase: 'input' })
    expect(frames[1].options).toEqual({ phase: 'input' })
    expect(frames[2].options).toEqual({ phase: 'input' })

    const leftSpace = {} as XRSpace
    const rightSpace = {} as XRSpace
    const inputSources = [
      createControllerInputSource('left', leftSpace),
      createControllerInputSource('right', rightSpace),
    ]
    const jointMap = createBodyJointMap()
    const spaceToJoint = new Map<XRBodySpaceLike, WebXRBodyJoint>()
    const jointToSpace = new Map<WebXRBodyJoint, XRBodySpaceLike>()
    const body: XRBodyLike = {
      size: 83,
      get: (joint) => {
        let s = jointToSpace.get(joint)
        if (!s) {
          s = { jointName: joint } as XRBodySpaceLike
          jointToSpace.set(joint, s)
          spaceToJoint.set(s, joint)
        }
        return s
      },
    }

    let bodyEnabled = true
    const xrFrame = {
      get body() {
        return bodyEnabled ? body : null
      },
      getPose: (space: XRSpace) => {
        if (space === leftSpace) {
          return createPose({ x: -0.68, y: 1.38, z: 0 }, { x: 0, y: 0, z: 0, w: 1 })
        }
        if (space === rightSpace) {
          return createPose({ x: 0.68, y: 1.38, z: 0 }, { x: 0, y: 0, z: 0, w: 1 })
        }
        const joint = spaceToJoint.get(space as XRBodySpaceLike)
        const p = joint ? jointMap[joint] : undefined
        return p ? createPose(p, { x: 0, y: 0, z: 0, w: 1 }) : undefined
      },
    } as unknown as XRFrame

    const state: MockFrameState = {
      gl: null,
      renderer: {
        xr: {
          isPresenting: true,
          getSession: () => ({ inputSources }) as unknown as XRSession,
          getReferenceSpace: () => ({}) as XRReferenceSpace,
          getFrame: () => xrFrame,
          getCamera: () => ({ position: new Vector3(0, 1.6, 0), quaternion: new Quaternion() }),
        },
      },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    }

    invokeRegisteredFrames(frames, state)
    expect(ref.current?.trackers.head).toBeDefined()
    expect(ref.current?.trackers.leftHand).toBeDefined()
    expect(ref.current?.trackers.rightHand).toBeDefined()
    expect(ref.current?.trackers.hips).toBeDefined()
    expect(ref.current?.trackers.chest).toBeDefined()
    expect(ref.current?.trackers.leftElbow).toBeDefined()
    expect(ref.current?.trackers.rightElbow).toBeDefined()
    expect(ref.current?.trackers.leftKnee).toBeDefined()
    expect(ref.current?.trackers.rightKnee).toBeDefined()
    expect(ref.current?.trackers.leftFoot).toBeDefined()
    expect(ref.current?.trackers.rightFoot).toBeDefined()

    // frame.body 消失時は身体部位が消え 3 点のみ残る
    bodyEnabled = false
    invokeRegisteredFrames(frames, state)
    expect(ref.current?.trackers.head).toBeDefined()
    expect(ref.current?.trackers.leftHand).toBeDefined()
    expect(ref.current?.trackers.hips).toBeUndefined()
    expect(ref.current?.trackers.leftFoot).toBeUndefined()
  })

  it('再レンダーで roles と footPitchOffset を切り替えると即座に反映される', () => {
    const alpha = 0.35
    const jointMap = createBodyJointMap(alpha)
    const spaceToJoint = new Map<XRBodySpaceLike, WebXRBodyJoint>()
    const jointToSpace = new Map<WebXRBodyJoint, XRBodySpaceLike>()
    const body: XRBodyLike = {
      size: 83,
      get: (joint) => {
        let s = jointToSpace.get(joint)
        if (!s) {
          s = { jointName: joint } as XRBodySpaceLike
          jointToSpace.set(joint, s)
          spaceToJoint.set(s, joint)
        }
        return s
      },
    }

    const xrFrame = {
      body,
      getPose: (space: XRSpace) => {
        const joint = spaceToJoint.get(space as XRBodySpaceLike)
        const p = joint ? jointMap[joint] : undefined
        return p ? createPose(p, { x: 0, y: 0, z: 0, w: 1 }) : undefined
      },
    } as unknown as XRFrame

    const state: MockFrameState = {
      gl: null,
      renderer: {
        xr: {
          isPresenting: true,
          getSession: () => ({ inputSources: [] }) as unknown as XRSession,
          getReferenceSpace: () => ({}) as XRReferenceSpace,
          getFrame: () => xrFrame,
          getCamera: () => ({ position: new Vector3(0, 1.6, 0), quaternion: new Quaternion() }),
        },
      },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    }

    const { ref, frames, rerender } = mountBodyHook({
      roles: ['hips', 'leftFoot'],
      footPitchOffset: 0,
    })
    invokeRegisteredFrames(frames, state)
    expect(ref.current?.trackers.hips).toBeDefined()
    expect(ref.current?.trackers.chest).toBeUndefined()
    expect(ref.current?.trackers.leftFoot?.rotation?.angleTo(new Quaternion())).toBeCloseTo(alpha)

    rerender({ roles: ['chest', 'leftFoot'], footPitchOffset: alpha })
    invokeRegisteredFrames(frames, state)
    expect(ref.current?.trackers.hips).toBeUndefined()
    expect(ref.current?.trackers.chest).toBeDefined()
    expect(ref.current?.trackers.leftFoot?.rotation?.angleTo(new Quaternion())).toBeCloseTo(0)
  })
})
