import { describe, expect, it } from 'vitest'
import type { XRManagerLike } from '../webxrSource.js'
import {
  createXRiftNativeDeviceSource,
  createXRiftNativeTrackerSource,
  hasXRiftNativeTrackers,
  parseTrackerRoleMapSpec,
  type XRiftTrackerPoseLike,
} from '../xriftNativeTrackerSource.js'

function pose(
  name: string,
  position: [number, number, number],
  orientation: [number, number, number, number],
  valid: { position?: boolean; orientation?: boolean } = {},
): XRiftTrackerPoseLike {
  return {
    name,
    serial: 'serial',
    positionValid: valid.position ?? true,
    orientationValid: valid.orientation ?? true,
    transform: {
      position: { x: position[0], y: position[1], z: position[2] },
      orientation: { x: orientation[0], y: orientation[1], z: orientation[2], w: orientation[3] },
    },
  }
}

function fakeXR(frame: unknown, presenting = true): XRManagerLike {
  // ADR: テストでは参照空間を xriftGetTrackers へ渡すだけなので、中身の無いオブジェクトで足りる。
  const referenceSpace = {} as XRReferenceSpace
  return {
    isPresenting: presenting,
    getSession: () => null,
    getReferenceSpace: () => referenceSpace,
    getFrame: () => frame as XRFrame,
    getCamera: () => {
      throw new Error('unused')
    },
  }
}

describe('createXRiftNativeTrackerSource', () => {
  it('xriftGetTrackers の姿勢をデバイス名から部位へ割り当て、消えた部位は外す', () => {
    let poses: XRiftTrackerPoseLike[] = [
      pose('WiVRn Generic Tracker #1', [0, 1, 0], [0, 0, 0, 1]),
      pose('WiVRn Generic Tracker #6', [-0.1, 0.1, 0], [0, 0, 0, 1]),
      pose('Unknown', [0, 0, 0], [0, 0, 0, 1]),
    ]
    const frame = { xriftGetTrackers: () => poses }
    const source = createXRiftNativeTrackerSource({ getXR: () => fakeXR(frame) })

    const result = source.sample(1 / 90)
    expect(source.isAvailable()).toBe(true)
    expect(Object.keys(result?.trackers ?? {}).sort()).toEqual(['hips', 'leftFoot'])
    expect(result?.trackers.hips?.position?.y).toBe(1)

    poses = [pose('WiVRn Generic Tracker #1', [0, 1.1, 0], [0, 0, 0, 1])]
    const next = source.sample(1 / 90)
    expect(Object.keys(next?.trackers ?? {})).toEqual(['hips'])
  })

  it('向きが無効・長さ 0 のデバイスは使わず、位置が無効なら回転のみにする', () => {
    const frame = {
      xriftGetTrackers: () => [
        pose('WiVRn Generic Tracker #1', [0, 1, 0], [0, 0, 0, 1], { orientation: false }),
        pose('WiVRn Generic Tracker #6', [0, 0, 0], [0, 0, 0, 0]),
        pose('WiVRn Generic Tracker #7', [0, 0, 0], [0, 0, 0, 2], { position: false }),
      ],
    }
    const source = createXRiftNativeTrackerSource({ getXR: () => fakeXR(frame) })
    const result = source.sample(1 / 90)
    expect(result?.trackers.hips).toBeUndefined()
    expect(result?.trackers.leftFoot).toBeUndefined()
    expect(result?.trackers.rightFoot?.position).toBeNull()
    expect(result?.trackers.rightFoot?.rotation?.w).toBeCloseTo(1)
  })

  it('roleMap の関数を毎フレーム読み直す', () => {
    let roleMap: Record<string, 'hips' | 'chest'> = { a: 'hips' }
    const frame = { xriftGetTrackers: () => [pose('a', [0, 1, 0], [0, 0, 0, 1])] }
    const source = createXRiftNativeTrackerSource({
      getXR: () => fakeXR(frame),
      roleMap: () => roleMap,
    })
    expect(Object.keys(source.sample(1 / 90)?.trackers ?? {})).toEqual(['hips'])
    roleMap = { a: 'chest' }
    expect(Object.keys(source.sample(1 / 90)?.trackers ?? {})).toEqual(['chest'])
  })

  it('API が無いフレーム・XR の外・呼び出しが例外のときは null を返す', () => {
    const noApi = createXRiftNativeTrackerSource({ getXR: () => fakeXR({}) })
    expect(noApi.sample(1 / 90)).toBeNull()
    expect(noApi.isAvailable()).toBe(false)

    const frame = {
      xriftGetTrackers: () => [pose('WiVRn Generic Tracker #1', [0, 1, 0], [0, 0, 0, 1])],
    }
    const notPresenting = createXRiftNativeTrackerSource({ getXR: () => fakeXR(frame, false) })
    expect(notPresenting.sample(1 / 90)).toBeNull()

    const throwing = createXRiftNativeTrackerSource({
      getXR: () =>
        fakeXR({
          xriftGetTrackers: () => {
            throw new Error('InvalidStateError')
          },
        }),
    })
    expect(throwing.sample(1 / 90)).toBeNull()
  })
})

describe('createXRiftNativeDeviceSource', () => {
  it('名前とシリアルの組をキーにし、表にある名前には部位ヒントを付け、同じキーは先の 1 台だけ返す', () => {
    const poses = [
      { ...pose('Tracker', [0, 1, 0], [0, 0, 0, 1]), serial: 'A' },
      { ...pose('Tracker', [0, 2, 0], [0, 0, 0, 1]), serial: 'B' },
      { ...pose('Tracker', [0, 3, 0], [0, 0, 0, 1]), serial: 'B' },
      { ...pose('WiVRn Generic Tracker #1', [0, 1, 0], [0, 0, 0, 1]), serial: '' },
    ]
    const source = createXRiftNativeDeviceSource({
      getXR: () => fakeXR({ xriftGetTrackers: () => poses }),
    })

    const devices = source.sample(1 / 90)?.devices ?? []
    expect(devices.map((d) => [d.key, d.roleHint])).toEqual([
      ['Tracker (A)', undefined],
      ['Tracker (B)', undefined],
      ['WiVRn Generic Tracker #1', 'hips'],
    ])
    expect(devices[1].pose.position?.y).toBe(2)
  })
})

describe('createXRiftNativeTrackerSource の割り当て', () => {
  it('getAssignment の手動の割り当てが表の部位ヒントより優先する', () => {
    const poses = [{ ...pose('WiVRn Generic Tracker #1', [0, 1, 0], [0, 0, 0, 1]), serial: '' }]
    const source = createXRiftNativeTrackerSource({
      getXR: () => fakeXR({ xriftGetTrackers: () => poses }),
      getAssignment: () => ({
        'WiVRn Generic Tracker #1': { origin: 'manual', role: 'chest' },
      }),
    })

    expect(Object.keys(source.sample(1 / 90)?.trackers ?? {})).toEqual(['chest'])
  })
})

describe('hasXRiftNativeTrackers', () => {
  it('xriftGetTrackers が関数のときだけ true', () => {
    expect(hasXRiftNativeTrackers(null)).toBe(false)
    expect(hasXRiftNativeTrackers({} as XRFrame)).toBe(false)
    expect(hasXRiftNativeTrackers({ xriftGetTrackers: () => [] } as unknown as XRFrame)).toBe(true)
  })
})

describe('parseTrackerRoleMapSpec', () => {
  it('#N を WiVRn のデバイス名に展開し、それ以外はそのまま使う', () => {
    expect(parseTrackerRoleMapSpec('hips=#3, chest=My Tracker')).toEqual({
      'WiVRn Generic Tracker #3': 'hips',
      'My Tracker': 'chest',
    })
  })

  it('知らない部位や書式違いは例外にする', () => {
    expect(() => parseTrackerRoleMapSpec('nose=#1')).toThrow('unknown role')
    expect(() => parseTrackerRoleMapSpec('hips')).toThrow('invalid role map entry')
  })
})
