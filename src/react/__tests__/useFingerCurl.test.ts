// @vitest-environment jsdom

import type { VRM, VRMHumanoid } from '@pixiv/three-vrm'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Object3D, Quaternion } from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FingerCurlData } from '../../core/types.js'
import { useFingerCurl } from '../useFingerCurl.js'

function createFingerVRM() {
  const leftIndex = new Object3D()
  const rightIndex = new Object3D()
  const bones: Record<string, Object3D> = {
    leftIndexProximal: leftIndex,
    rightIndexProximal: rightIndex,
  }
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
  } as unknown as VRMHumanoid
  return { vrm: { humanoid } as VRM, leftIndex, rightIndex }
}

describe('useFingerCurl', () => {
  const roots: Root[] = []

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })

  afterEach(() => {
    for (const root of roots) {
      act(() => {
        root.unmount()
      })
    }
    roots.length = 0
    document.body.innerHTML = ''
  })

  it('fingers に一本化された入力を滑らかに補間し、undefined に戻すと開いた手へ戻る', () => {
    const { vrm, leftIndex, rightIndex } = createFingerVRM()
    let update: ((target: FingerCurlData | undefined, delta: number) => void) | null = null

    function Harness() {
      const { updateFingerCurl } = useFingerCurl({ vrm })
      update = updateFingerCurl
      return null
    }

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => {
      root.render(createElement(Harness))
    })
    if (!update) throw new Error('updateFingerCurl が取得できませんでした')
    const tick: (target: FingerCurlData | undefined, delta: number) => void = update

    // 最初は開いた手（静止最適化が効き、回転は変わらない）
    tick(undefined, 0.016)
    expect(leftIndex.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)

    // 左の人差し指だけ握る
    const grip: FingerCurlData = {
      fingers: {
        left: { thumb: 0, index: 1, middle: 0, ring: 0, little: 0 },
      },
      spread: {
        left: { index: 15, ring: 0, little: 0 },
      },
    }
    tick(grip, 0.02)
    const midAngle = leftIndex.quaternion.angleTo(new Quaternion())
    expect(midAngle).toBeGreaterThan(0.1)
    expect(rightIndex.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)

    // 入力が途絶えると 0 に向かって補間され、最終的に単位回転へ戻る
    for (let i = 0; i < 40; i++) {
      tick(undefined, 0.05)
    }
    expect(leftIndex.quaternion.angleTo(new Quaternion())).toBeCloseTo(0)
  })
})
