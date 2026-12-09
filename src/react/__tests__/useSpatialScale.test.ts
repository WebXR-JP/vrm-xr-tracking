// @vitest-environment jsdom

import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Object3D } from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createUserHeightStore,
  DEFAULT_USER_HEIGHT,
  EYE_HEIGHT_RATIO,
  type UserHeightStore,
} from '../../core/spatialScale.js'
import {
  type SpatialScaleState,
  type UserHeightState,
  useSpatialScale,
  useUserHeight,
} from '../useSpatialScale.js'

function createMockAvatar(eyeHeight: number): VRM {
  const scene = new Object3D()
  const hips = new Object3D()
  const hipsY = eyeHeight * 0.55
  hips.position.set(0, hipsY, 0)
  const head = new Object3D()
  const headY = eyeHeight - hipsY - 0.08
  head.position.set(0, headY, 0)
  const leftEye = new Object3D()
  leftEye.position.set(0.03, 0.08, 0.08)
  const rightEye = new Object3D()
  rightEye.position.set(-0.03, 0.08, 0.08)

  scene.add(hips)
  hips.add(head)
  head.add(leftEye)
  head.add(rightEye)
  scene.updateMatrixWorld(true)

  const bones: Record<string, Object3D> = { hips, head, leftEye, rightEye }
  const normalizedRestPose: VRMPose = { hips: { position: [0, hipsY, 0] } }
  // ADR: テスト用 VRM モックとして最小限の humanoid プロパティのみ実装して型変換する
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
    normalizedRestPose,
  } as unknown as VRMHumanoid

  return { scene, humanoid } as unknown as VRM
}

describe('useUserHeight / useSpatialScale', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // ADR: React 19 の act() 警告を抑制するため、jsdom テスト環境フラグを明示設定する
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('useUserHeight でストアの身長を読み取り、更新・リセットが他コンポーネントにも同期する', () => {
    const store = createUserHeightStore({ initialHeight: 1.65 })
    let stateA: UserHeightState | null = null
    let stateB: UserHeightState | null = null

    function ConsumerA() {
      stateA = useUserHeight(store)
      return null
    }

    function ConsumerB() {
      stateB = useUserHeight(store)
      return null
    }

    act(() => {
      root.render(createElement('div', null, createElement(ConsumerA), createElement(ConsumerB)))
    })

    expect(stateA!.userHeight).toBeCloseTo(1.65)
    expect(stateB!.userHeight).toBeCloseTo(1.65)

    act(() => {
      stateA!.setUserHeight(1.82)
    })

    expect(stateA!.userHeight).toBeCloseTo(1.82)
    expect(stateB!.userHeight).toBeCloseTo(1.82)

    act(() => {
      stateB!.resetUserHeight()
    })

    expect(stateA!.userHeight).toBeCloseTo(1.65)
    expect(stateB!.userHeight).toBeCloseTo(1.65)
  })

  it('useSpatialScale は VRM からアバター身長を自動計測し、ユーザー身長変更に応じて空間スケールを再計算する', () => {
    const store: UserHeightStore = createUserHeightStore({ initialHeight: 1.6 })
    const avatar = createAvatarModelWithHeight(1.2)
    let latest: SpatialScaleState | null = null

    function TestComponent({ vrm }: { vrm: VRM | null }) {
      latest = useSpatialScale(vrm, { store })
      return null
    }

    act(() => {
      root.render(createElement(TestComponent, { vrm: avatar }))
    })

    expect(latest!.userHeight).toBeCloseTo(1.6)
    expect(latest!.avatarHeight).toBeCloseTo(1.2)
    expect(latest!.scale).toBeCloseTo(1.2 / 1.6)

    act(() => {
      store.setHeight(2.0)
    })

    expect(latest!.userHeight).toBeCloseTo(2.0)
    expect(latest!.scale).toBeCloseTo(1.2 / 2.0)

    act(() => {
      root.render(createElement(TestComponent, { vrm: null }))
    })

    expect(latest!.avatarHeight).toBeNull()
    expect(latest!.scale).toBe(1)
  })

  it('options.avatarHeight が明示指定された場合は VRM 計測より優先される', () => {
    const store = createUserHeightStore()
    const avatar = createAvatarModelWithHeight(1.2)
    let latest: SpatialScaleState | null = null

    function TestComponent() {
      latest = useSpatialScale(avatar, { store, avatarHeight: 1.7 })
      return null
    }

    act(() => {
      root.render(createElement(TestComponent))
    })

    expect(latest!.userHeight).toBeCloseTo(DEFAULT_USER_HEIGHT)
    expect(latest!.avatarHeight).toBeCloseTo(1.7)
    expect(latest!.scale).toBeCloseTo(1.7 / DEFAULT_USER_HEIGHT)
  })
})

function createAvatarModelWithHeight(avatarHeight: number): VRM {
  return createMockAvatar(avatarHeight * EYE_HEIGHT_RATIO)
}
