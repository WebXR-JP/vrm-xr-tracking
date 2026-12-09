// @vitest-environment jsdom

import { act, createElement, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Quaternion, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TrackerPose, TrackingFrame, TrackingInputSource } from '../../core/types.js'
import {
  createTrackingHooks,
  type R3FFrameStateLike,
  type UseInputFrame,
} from '../trackingHooks.js'

interface RecordedRegistration {
  callback: (state: R3FFrameStateLike, delta: number) => void
}

function createHipsFrame(): TrackingFrame {
  const hips: TrackerPose = { position: new Vector3(0, 0.95, 0), rotation: new Quaternion() }
  return { trackers: { hips } }
}

describe('createTrackingHooks', () => {
  const mountedRoots: Root[] = []
  let registrations: RecordedRegistration[]

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    registrations = []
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

  function mountAllHooks(useInputFrame: UseInputFrame) {
    const hooks = createTrackingHooks(useInputFrame)
    const fake: TrackingInputSource = { id: 'fake', sample: () => createHipsFrame() }
    let captured: RefObject<TrackingFrame | null> | null = null
    function Harness() {
      const webxr = hooks.useWebXRTrackingSource({ gripToWristOffset: 0 })
      const body = hooks.useWebXRBodyTrackingSource()
      const native = hooks.useXRiftNativeTrackerSource()
      const ref = hooks.useTrackingInput([webxr, body, native, fake])
      captured = ref
      return null
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    mountedRoots.push(root)
    act(() => {
      root.render(createElement(Harness))
    })
    if (!captured) throw new Error('useTrackingInput の ref が取得できませんでした')
    // クロージャへの代入を型に反映させるため、既存テストと同様に境界で変換する
    return captured as RefObject<TrackingFrame | null>
  }

  it('注入した登録関数で4フックが登録され、合成フレームをサンプリングする', () => {
    const ref = mountAllHooks((callback) => {
      registrations.push({ callback })
    })
    // 4 フックがすべて注入した登録関数を通る（r3f10 の extension 側は使わない）
    expect(registrations).toHaveLength(4)
    const state: R3FFrameStateLike = {
      gl: null,
      renderer: null,
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    }
    for (const registration of registrations) {
      registration.callback(state, 0.016)
    }
    // WebXR 系ソースは XR が無いため非アクティブで、fake の hips が合成結果に残る
    expect(ref.current?.trackers.hips?.position?.toArray()).toEqual([0, 0.95, 0])
  })

  it('異なる登録関数からは独立したフック一式が作られる', () => {
    const first = createTrackingHooks(() => {})
    const second = createTrackingHooks(() => {})
    expect(first).not.toBe(second)
    expect(first.useTrackingInput).not.toBe(second.useTrackingInput)
  })
})
