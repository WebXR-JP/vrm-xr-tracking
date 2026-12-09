// @vitest-environment jsdom
/// <reference types="vite/client" />

import { act, createElement, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Quaternion, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrackerPose, TrackingFrame, TrackingInputSource } from '../../core/types.js'

interface RecordedFrame {
  callback: (state: unknown, delta: number) => void
  priority: number | undefined
}

const recordedFrames: RecordedFrame[] = []

vi.mock('@react-three/fiber', () => ({
  useFrame: (callback: (state: unknown, delta: number) => void, priority?: number) => {
    recordedFrames.push({ callback, priority })
  },
}))

import {
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
  useXRiftNativeTrackerSource,
} from '../index.js'

function createHipsFrame(): TrackingFrame {
  const hips: TrackerPose = { position: new Vector3(0, 0.95, 0), rotation: new Quaternion() }
  return { trackers: { hips } }
}

describe('react-r3f9 入口', () => {
  const mountedRoots: Root[] = []

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    recordedFrames.length = 0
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

  it('4フックがすべて useFrame(cb, -1) で登録される（描画を乗っ取らない）', () => {
    const fake: TrackingInputSource = { id: 'fake', sample: () => createHipsFrame() }
    let captured: RefObject<TrackingFrame | null> | null = null
    function Harness() {
      const webxr = useWebXRTrackingSource({ gripToWristOffset: 0 })
      const body = useWebXRBodyTrackingSource()
      const native = useXRiftNativeTrackerSource()
      const ref = useTrackingInput([webxr, body, native, fake])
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
    expect(recordedFrames).toHaveLength(4)
    for (const frame of recordedFrames) {
      expect(frame.priority).toBe(-1)
    }
    if (!captured) throw new Error('useTrackingInput の ref が取得できませんでした')
    // クロージャへの代入を型に反映させるため、既存テストと同様に境界で変換する
    const ref = captured as RefObject<TrackingFrame | null>

    // R3F v9 のフレーム状態（`renderer` は無く `gl` に XR マネージャーが載る）
    const state = {
      gl: {
        xr: {
          isPresenting: false,
          getSession: () => null,
          getReferenceSpace: () => null,
          getFrame: () => null,
          getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
        },
      },
      camera: { position: new Vector3(), quaternion: new Quaternion() },
    }
    for (const frame of recordedFrames) {
      frame.callback(state, 0.016)
    }
    // WebXR 系ソースは非アクティブで、fake の hips が合成結果に残る
    expect(ref.current?.trackers.hips?.position?.toArray()).toEqual([0, 0.95, 0])
  })

  it('r3f9 入口のソースは @react-three/fiber/extension を import しない', () => {
    // ビルド成果物ではなくソースを読むことで、dist の有無に依存せず検証する
    const sources = import.meta.glob('../*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
    expect(Object.keys(sources).some((path) => path.endsWith('index.ts'))).toBe(true)
    for (const [path, content] of Object.entries(sources)) {
      expect(content, path).not.toContain('fiber/extension')
    }
    const indexSource = Object.entries(sources).find(([path]) => path.endsWith('index.ts'))?.[1]
    expect(indexSource).toContain("from '@react-three/fiber'")
  })
})
