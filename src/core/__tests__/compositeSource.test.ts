import { Quaternion, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import { createCompositeTrackingSource } from '../compositeSource.js'
import { createTrackerSource } from '../trackerSource.js'
import type { TrackingInputSource } from '../types.js'

describe('createCompositeTrackingSource', () => {
  it('すべてのソースが null のときは null を返し、全ソースの sample(delta) を呼び出す', () => {
    const s1: TrackingInputSource = { id: 's1', sample: vi.fn(() => null) }
    const s2: TrackingInputSource = { id: 's2', sample: vi.fn(() => null) }
    const composite = createCompositeTrackingSource([s1, s2])

    expect(composite.sample(0.016)).toBeNull()
    expect(s1.sample).toHaveBeenCalledWith(0.016)
    expect(s2.sample).toHaveBeenCalledWith(0.016)
  })

  it('WebXR 3点＋外部 FBT のハイブリッド構成で重複部位を先勝ち合成する', () => {
    const webxr = createTrackerSource({ id: 'webxr' })
    const fbt = createTrackerSource({ id: 'slimevr' })

    webxr.setTracker('head', new Vector3(0, 1.65, 0), new Quaternion())
    webxr.setTracker('leftHand', new Vector3(-0.3, 1.2, -0.3), new Quaternion())
    webxr.setTracker('rightHand', new Vector3(0.3, 1.2, -0.3), new Quaternion())

    // FBT 側にも head が含まれていても、先頭の webxr が勝つ。hips / feet は FBT が補完する
    fbt.setTracker('head', new Vector3(9, 9, 9), new Quaternion())
    fbt.setTracker('hips', new Vector3(0, 0.95, 0), new Quaternion())
    fbt.setTracker('leftFoot', new Vector3(-0.15, 0.05, 0), new Quaternion())

    const composite = createCompositeTrackingSource([webxr, fbt])
    const frame = composite.sample(0.016)

    expect(frame).not.toBeNull()
    expect(frame?.trackers.head?.position?.toArray()).toEqual([0, 1.65, 0])
    expect(frame?.trackers.leftHand?.position?.toArray()).toEqual([-0.3, 1.2, -0.3])
    expect(frame?.trackers.hips?.position?.toArray()).toEqual([0, 0.95, 0])
    expect(frame?.trackers.leftFoot?.position?.toArray()).toEqual([-0.15, 0.05, 0])
  })

  it('上位ソースが回転のみ 3DoF でも下位ソースの position と混合せず、部位単位で先勝ちになる', () => {
    const rotOnlySource = createTrackerSource({ id: 'imu' })
    const posSource = createTrackerSource({ id: 'camera' })

    const rot = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.5)
    rotOnlySource.setTracker('hips', null, rot)
    posSource.setTracker('hips', new Vector3(0, 0.9, 0), new Quaternion())

    const composite = createCompositeTrackingSource([rotOnlySource, posSource])
    const frame = composite.sample(0.016)

    expect(frame?.trackers.hips?.position).toBeNull()
    expect(frame?.trackers.hips?.rotation?.angleTo(rot)).toBeCloseTo(0)
  })

  it('roles フィルタと includeFingers: false が機能し、指データは左右単位で先勝ち合成される', () => {
    const primary = createTrackerSource({ id: 'primary' })
    const secondary = createTrackerSource({ id: 'secondary' })

    primary.setTracker('head', new Vector3(0, 1.6, 0), new Quaternion())
    primary.setTracker('hips', new Vector3(0, 1.0, 0), new Quaternion())
    primary.setFingers({
      fingers: { left: { thumb: 1, index: 1, middle: 1, ring: 1, little: 1 } },
      spread: { left: { index: 10, ring: -5, little: -10 } },
    })

    secondary.setTracker('hips', new Vector3(0, 0.85, 0), new Quaternion())
    secondary.setFingers({
      fingers: {
        left: { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 },
        right: { thumb: 0.4, index: 0.9, middle: 0.9, ring: 0.9, little: 0.9 },
      },
    })

    const composite = createCompositeTrackingSource([
      { source: primary, roles: ['head'] },
      { source: secondary, roles: ['hips'] },
    ])
    const frame = composite.sample(0.016)

    // primary は head のみ許可なので hips は secondary が採用される
    expect(frame?.trackers.head?.position?.y).toBeCloseTo(1.6)
    expect(frame?.trackers.hips?.position?.y).toBeCloseTo(0.85)
    // 指は左が primary、右が secondary からそれぞれ採用される
    expect(frame?.fingers?.fingers.left?.index).toBe(1)
    expect(frame?.fingers?.spread?.left?.index).toBe(10)
    expect(frame?.fingers?.fingers.right?.index).toBe(0.9)
    expect(frame?.fingers?.spread?.right).toBeUndefined()

    // includeFingers: false を指定すると primary の指は無視され secondary の指が使われる
    const noPrimaryFingers = createCompositeTrackingSource([
      { source: primary, includeFingers: false },
      secondary,
    ])
    const frame2 = noPrimaryFingers.sample(0.016)
    expect(frame2?.fingers?.fingers.left?.index).toBe(0)
    expect(frame2?.fingers?.fingers.right?.index).toBe(0.9)
  })
})
