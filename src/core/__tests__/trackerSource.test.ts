import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { createTrackerSource } from '../trackerSource.js'
import type { FingerCurlData } from '../types.js'

describe('createTrackerSource', () => {
  it('何も設定されていない状態では sample() が null を返す', () => {
    const source = createTrackerSource({ id: 'slimevr' })
    expect(source.id).toBe('slimevr')
    expect(source.sample(0.016)).toBeNull()
  })

  it('6DoF・回転のみ 3DoF・位置のみ 3DoF の各形態を保持して返す', () => {
    const source = createTrackerSource({ id: 'fbt' })
    const hipsPos = new Vector3(0, 0.95, 0)
    const hipsRot = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.3)
    const chestRot = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.2)
    const elbowPos = new Vector3(-0.35, 1.15, 0.1)

    source.setTracker('hips', hipsPos, hipsRot)
    source.setTracker('chest', null, chestRot)
    source.setTracker('leftElbow', elbowPos, null)

    // 呼び出し元のベクトルを変更してもソース内部の値が破壊されない
    hipsPos.set(9, 9, 9)

    const frame = source.sample(0.016)
    expect(frame).not.toBeNull()
    expect(frame?.trackers.hips?.position?.toArray()).toEqual([0, 0.95, 0])
    expect(frame?.trackers.hips?.rotation?.angleTo(hipsRot)).toBeCloseTo(0)

    expect(frame?.trackers.chest?.position).toBeNull()
    expect(frame?.trackers.chest?.rotation?.angleTo(chestRot)).toBeCloseTo(0)

    expect(frame?.trackers.leftElbow?.position?.toArray()).toEqual([-0.35, 1.15, 0.1])
    expect(frame?.trackers.leftElbow?.rotation).toBeNull()
  })

  it('setTracker(role, null, null)・clearTracker・clearAll で部位や指を削除できる', () => {
    const source = createTrackerSource({ id: 'fbt' })
    source.setTracker('hips', new Vector3(0, 1, 0), new Quaternion())
    source.setTracker('leftFoot', new Vector3(-0.1, 0.05, 0), null)
    source.setFingers({
      fingers: { left: { thumb: 0.5, index: 0.5, middle: 0.5, ring: 0.5, little: 0.5 } },
    })

    source.setTracker('hips', null, null)
    expect(source.sample(0)?.trackers.hips).toBeUndefined()
    expect(source.sample(0)?.trackers.leftFoot).toBeDefined()

    source.clearTracker('leftFoot')
    // 指データが残っている間はフレームを返す
    expect(source.sample(0)?.fingers?.fingers.left?.index).toBe(0.5)

    source.clearAll()
    expect(source.sample(0)).toBeNull()
  })

  it('staleTimeoutSeconds 経過で更新が途絶えた部位だけが自動的に失効する', () => {
    const source = createTrackerSource({ id: 'osc', staleTimeoutSeconds: 1.0 })
    source.setTracker('hips', new Vector3(0, 1, 0), new Quaternion())
    source.setTracker('leftFoot', new Vector3(-0.1, 0.05, 0), new Quaternion())

    // 0.6 秒後: どちらも有効、ここで hips だけ更新する
    let frame = source.sample(0.6)
    expect(frame?.trackers.hips).toBeDefined()
    expect(frame?.trackers.leftFoot).toBeDefined()
    source.setTracker('hips', new Vector3(0, 1.05, 0), new Quaternion())

    // さらに 0.5 秒後（累計 1.1 秒）: leftFoot だけ失効し、hips は残る
    frame = source.sample(0.5)
    expect(frame?.trackers.hips?.position?.y).toBeCloseTo(1.05)
    expect(frame?.trackers.leftFoot).toBeUndefined()

    // さらに 1.0 秒後: hips も失効し、アクティブ部位が無くなり null を返す
    expect(source.sample(1.0)).toBeNull()
  })

  it('setFingers は入力オブジェクトをディープコピーして外部変更から隔離する', () => {
    const source = createTrackerSource({ id: 'gloves' })
    const input: FingerCurlData = {
      fingers: { right: { thumb: 0.1, index: 0.8, middle: 0.2, ring: 0.3, little: 0.4 } },
      spread: { right: { index: 12, ring: -4, little: -8 } },
    }
    source.setFingers(input)

    // 元のオブジェクトを書き換えてもソース内部は変わらない
    if (input.fingers.right) input.fingers.right.index = 0
    if (input.spread?.right) input.spread.right.index = 0

    const frame = source.sample(0.016)
    expect(frame?.fingers?.fingers.right?.index).toBe(0.8)
    expect(frame?.fingers?.spread?.right?.index).toBe(12)
  })
})
