import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import type { XRManagerLike } from '../../core/vrTransforms.js'
import { resolveXRManager } from '../r3fAdapter.js'

function createMockXR(): XRManagerLike {
  return {
    isPresenting: false,
    getSession: () => null,
    getReferenceSpace: () => null,
    getFrame: () => null,
    getCamera: () => ({ position: new Vector3(), quaternion: new Quaternion() }),
  }
}

describe('resolveXRManager', () => {
  const camera = { position: new Vector3(), quaternion: new Quaternion() }

  it('R3F v10 WebGPU 状態（gl が null）では renderer.xr を返す', () => {
    const rendererXR = createMockXR()
    expect(resolveXRManager({ gl: null, renderer: { xr: rendererXR }, camera })).toBe(rendererXR)
  })

  it('v10 /legacy のように両方存在する場合は renderer.xr を優先して返す', () => {
    const rendererXR = createMockXR()
    const glXR = createMockXR()
    expect(resolveXRManager({ gl: { xr: glXR }, renderer: { xr: rendererXR }, camera })).toBe(
      rendererXR,
    )
  })

  it('R3F v9 状態（renderer が undefined）では gl.xr にフォールバックする', () => {
    const glXR = createMockXR()
    expect(resolveXRManager({ gl: { xr: glXR }, camera })).toBe(glXR)
  })

  it('renderer と gl のどちらにも xr が無ければ undefined を返す', () => {
    expect(resolveXRManager({ gl: null, renderer: null, camera })).toBeUndefined()
    expect(resolveXRManager({ gl: { xr: null }, renderer: undefined, camera })).toBeUndefined()
  })
})
