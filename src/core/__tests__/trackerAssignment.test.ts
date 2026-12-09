import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { solveMinCostAssignment } from '../minCostAssignment.js'
import {
  autoAssignTrackers,
  createAssignedTrackingSource,
  createTrackerAssignmentStore,
  type PositionedTrackerPose,
  parseTrackerAssignment,
  resolveDeviceRoles,
  type TrackerAssignment,
} from '../trackerAssignment.js'
import { TRACKER_ROLE_TO_VRM_BONE } from '../trackerCalibration.js'
import type { DeviceTrackerPose, DeviceTrackingFrame, TrackerRole } from '../types.js'
import { createFullBodyVRM, type FbtRig } from './fullBodyRig.js'

const Y_AXIS = new Vector3(0, 1, 0)

function device(
  key: string,
  position: Vector3 | null,
  roleHint?: TrackerRole,
  rotation: Quaternion | null = new Quaternion(),
): DeviceTrackerPose {
  const pose = position
    ? rotation
      ? { position, rotation }
      : { position, rotation: null }
    : { position: null, rotation: rotation ?? new Quaternion() }
  return { key, name: key, pose, roleHint }
}

/** アバターを `standAt` に `yaw` の向きで立たせたとき、VRM ローカル位置がトラッキング空間でどこに来るか */
function toTracking(vrmLocal: Vector3, standAt: Vector3, yaw: number): Vector3 {
  return new Vector3(-vrmLocal.x, vrmLocal.y, -vrmLocal.z)
    .applyQuaternion(new Quaternion().setFromAxisAngle(Y_AXIS, yaw))
    .add(standAt)
}

/** アバターと同じ体格のユーザーが `standAt` で `yaw` を向いて T ポーズを取ったときの頭（目）の姿勢 */
function headPose(rig: FbtRig, standAt: Vector3, yaw: number): PositionedTrackerPose {
  const eye = rig.restVrmPositions.leftEye
    .clone()
    .add(rig.restVrmPositions.rightEye)
    .multiplyScalar(0.5)
  return {
    position: toTracking(eye, standAt, yaw),
    rotation: new Quaternion().setFromAxisAngle(Y_AXIS, yaw),
  }
}

function bonePosition(rig: FbtRig, role: TrackerRole, standAt: Vector3, yaw: number): Vector3 {
  return toTracking(rig.restVrmPositions[TRACKER_ROLE_TO_VRM_BONE[role]], standAt, yaw)
}

describe('solveMinCostAssignment', () => {
  it('貪欲に近い順で取ると総コストが悪化する入力でも、総コスト最小の組を返す', () => {
    // 行 0 が列 0 を貪欲に取ると、行 1 は 100 の列 1 しか残らない。最小は (0→1, 1→0) の 2
    const cost = [
      [0, 1],
      [1, 100],
    ]
    expect(solveMinCostAssignment(cost)).toEqual([1, 0])
  })

  it('列が行より多いときは使わない列が残る', () => {
    const cost = [[5, 1, 3]]
    expect(solveMinCostAssignment(cost)).toEqual([1])
  })
})

describe('resolveDeviceRoles', () => {
  it('同じ部位を取り合うときは 手動 → 部位ヒント → 自動 の順で取る', () => {
    const devices = [
      device('auto', new Vector3()),
      device('hint', new Vector3(), 'hips'),
      device('manual', new Vector3()),
    ]
    const assignment: TrackerAssignment = {
      auto: { origin: 'auto', role: 'hips' },
      manual: { origin: 'manual', role: 'hips' },
    }
    expect([...resolveDeviceRoles(devices, assignment)]).toEqual([['manual', 'hips']])
    expect([...resolveDeviceRoles(devices, { auto: assignment.auto })]).toEqual([['hint', 'hips']])
  })

  it('手動で使わないとしたデバイスは、部位ヒントがあっても部位を持たない', () => {
    const devices = [device('a', new Vector3(), 'hips')]
    const roles = resolveDeviceRoles(devices, { a: { origin: 'manual', role: null } })
    expect(roles.size).toBe(0)
  })
})

describe('autoAssignTrackers', () => {
  const roles: TrackerRole[] = [
    'hips',
    'chest',
    'leftElbow',
    'rightElbow',
    'leftKnee',
    'rightKnee',
    'leftFoot',
    'rightFoot',
  ]

  it('どこでどちらを向いて立っていても、T ポーズのトラッカーを左右を取り違えずに部位へ当てる', () => {
    const rig = createFullBodyVRM()
    const standAt = new Vector3(1.5, 0, -0.7)
    const yaw = Math.PI * 0.6
    // 装着位置のずれ（数 cm）を部位ごとに変えて足し、一覧の順番も部位の並びと変えておく
    const devices = [...roles].reverse().map((role, i) => {
      const position = bonePosition(rig, role, standAt, yaw).add(
        new Vector3(0.04 * Math.cos(i), 0.03 * Math.sin(i), 0.05),
      )
      return device(`tracker-${role}`, position)
    })

    const result = autoAssignTrackers(rig.vrm, devices, headPose(rig, standAt, yaw))

    expect(result).toEqual(Object.fromEntries(roles.map((role) => [`tracker-${role}`, role])))
  })

  it('どの部位からも遠いトラッカーと、位置を持たないトラッカーは割り当てない', () => {
    const rig = createFullBodyVRM()
    const origin = new Vector3()
    const devices = [
      device('hips', bonePosition(rig, 'hips', origin, 0)),
      device('desk', new Vector3(2, 0.8, 0)),
      device('imu', null),
    ]

    const result = autoAssignTrackers(rig.vrm, devices, headPose(rig, origin, 0))

    expect(result).toEqual({ hips: 'hips' })
  })

  it('手動の割り当てと部位ヒントのデバイスは推定し直さず、その部位はほかのトラッカーに回さない', () => {
    const rig = createFullBodyVRM()
    const origin = new Vector3()
    // 左足の位置にあるトラッカーを手で右足にしていて、腰は部位ヒントで決まっている。
    // 腰の位置にある 3 台目は、腰を取れず、ほかの部位は遠いので割り当たらない
    const devices = [
      device('manual', bonePosition(rig, 'leftFoot', origin, 0)),
      device('hinted', bonePosition(rig, 'hips', origin, 0), 'hips'),
      device('free', bonePosition(rig, 'hips', origin, 0)),
    ]

    const result = autoAssignTrackers(rig.vrm, devices, headPose(rig, origin, 0), {
      assignment: { manual: { origin: 'manual', role: 'rightFoot' } },
    })

    expect(result).toEqual({})
  })
})

describe('createTrackerAssignmentStore', () => {
  it('手で部位を決めると、同じ部位を持っていたほかのデバイスからは外れる', () => {
    const store = createTrackerAssignmentStore({ a: { origin: 'auto', role: 'hips' } })
    store.assign('b', 'hips')
    expect(store.getAssignment()).toEqual({ b: { origin: 'manual', role: 'hips' } })
  })

  it('自動割り当てはこれまでの自動割り当てを置き換え、手動の割り当ては残す', () => {
    const rig = createFullBodyVRM()
    const origin = new Vector3()
    const store = createTrackerAssignmentStore({
      stale: { origin: 'auto', role: 'chest' },
      pinned: { origin: 'manual', role: null },
    })
    let notified = 0
    store.subscribe(() => notified++)

    store.autoAssign(
      rig.vrm,
      [device('hips', bonePosition(rig, 'hips', origin, 0))],
      headPose(rig, origin, 0),
    )

    expect(store.getAssignment()).toEqual({
      pinned: { origin: 'manual', role: null },
      hips: { origin: 'auto', role: 'hips' },
    })
    expect(notified).toBe(1)
  })
})

describe('parseTrackerAssignment', () => {
  it('JSON にした割り当てを読み戻せる', () => {
    const assignment: TrackerAssignment = {
      a: { origin: 'manual', role: null },
      b: { origin: 'auto', role: 'leftFoot' },
    }
    expect(parseTrackerAssignment(JSON.parse(JSON.stringify(assignment)))).toEqual(assignment)
  })

  it('知らない部位、自動なのに部位が無いもの、形の違う値は受け付けない', () => {
    expect(parseTrackerAssignment({ a: { origin: 'manual', role: 'tail' } })).toBeNull()
    expect(parseTrackerAssignment({ a: { origin: 'auto', role: null } })).toBeNull()
    expect(parseTrackerAssignment([])).toBeNull()
    expect(parseTrackerAssignment('x')).toBeNull()
  })
})

describe('createAssignedTrackingSource', () => {
  it('割り当てた部位の姿勢を返し、割り当ての変更は次の sample から反映する', () => {
    const frame: DeviceTrackingFrame = {
      devices: [device('a', new Vector3(0, 1, 0)), device('b', new Vector3(0, 0.1, 0), 'leftFoot')],
    }
    let assignment: TrackerAssignment = { a: { origin: 'manual', role: 'hips' } }
    const source = createAssignedTrackingSource(
      { id: 'devices', sample: () => frame },
      () => assignment,
    )

    const first = source.sample(1 / 90)
    expect(Object.keys(first?.trackers ?? {}).sort()).toEqual(['hips', 'leftFoot'])
    expect(first?.trackers.hips?.position?.y).toBe(1)
    expect(source.getDeviceFrame()).toBe(frame)

    assignment = { a: { origin: 'manual', role: 'chest' } }
    const second = source.sample(1 / 90)
    expect(Object.keys(second?.trackers ?? {}).sort()).toEqual(['chest', 'leftFoot'])
  })

  it('デバイスソースが非アクティブなら null を返す', () => {
    const source = createAssignedTrackingSource({ id: 'devices', sample: () => null })
    expect(source.sample(1 / 90)).toBeNull()
    expect(source.getDeviceFrame()).toBeNull()
  })
})
