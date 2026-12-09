import type { VRM } from '@pixiv/three-vrm'
import { Object3D, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import {
  computeHandsForwardYaw,
  computeTargetBodyYaw,
  DEFAULT_BODY_YAW,
  resetBodyYaw,
  stepBodyYaw,
  updateBodyYaw,
  wrapAngle,
} from '../bodyYaw'

const DEG = Math.PI / 180

/** 体の yaw に対して、その体の左右へ両手を広げた位置（scene ローカル、肩幅 0.5m） */
function handsFacing(yaw: number, halfWidth = 0.25): { left: Vector3; right: Vector3 } {
  // アバターの左は +X（yaw 0 のとき）。yaw で Y 軸回りに回す
  const lx = Math.cos(yaw) * halfWidth
  const lz = -Math.sin(yaw) * halfWidth
  return {
    left: new Vector3(lx, 1, lz),
    right: new Vector3(-lx, 1, -lz),
  }
}

function createVRM(): { vrm: VRM; hips: Object3D } {
  const scene = new Object3D()
  const hips = new Object3D()
  scene.add(hips)
  const vrm = {
    scene,
    humanoid: {
      getNormalizedBoneNode: (name: string) => (name === 'hips' ? hips : null),
    },
  } as unknown as VRM
  return { vrm, hips }
}

describe('wrapAngle', () => {
  it('-π〜π に丸める', () => {
    expect(wrapAngle((3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2)
    expect(wrapAngle((-3 * Math.PI) / 2)).toBeCloseTo(Math.PI / 2)
    expect(wrapAngle(0.3)).toBeCloseTo(0.3)
  })
})

describe('computeHandsForwardYaw', () => {
  it.each([0, 30, 90, -120, 170])('両手を広げた体の向き %d° を返す', (deg) => {
    const { left, right } = handsFacing(deg * DEG)
    const result = computeHandsForwardYaw(left, right)
    expect(result.weight).toBe(1)
    expect(wrapAngle(result.yaw - deg * DEG)).toBeCloseTo(0)
  })

  it('両手が近いと重みは 0', () => {
    const { left, right } = handsFacing(0, 0.05)
    expect(computeHandsForwardYaw(left, right).weight).toBe(0)
  })

  it('片手が無ければ重みは 0', () => {
    expect(computeHandsForwardYaw(new Vector3(), null).weight).toBe(0)
  })
})

describe('computeTargetBodyYaw', () => {
  it('両手が使えなければ頭の向き', () => {
    expect(computeTargetBodyYaw(0.5, { yaw: 0, weight: 0 })).toBeCloseTo(0.5)
  })

  it('両手の向きを handWeight だけ混ぜる', () => {
    const target = computeTargetBodyYaw(0, { yaw: 40 * DEG, weight: 1 })
    expect(target).toBeCloseTo(40 * DEG * DEFAULT_BODY_YAW.handWeight)
  })

  it('両手の向きが頭と逆（腕を交差）なら使わない', () => {
    expect(computeTargetBodyYaw(0, { yaw: Math.PI, weight: 1 })).toBeCloseTo(0)
  })
})

describe('stepBodyYaw', () => {
  it('遊び以下の差では回らない', () => {
    expect(stepBodyYaw(0, 15 * DEG, 15 * DEG, 1)).toBe(0)
  })

  it('遊びを超えた分へなめらかに近づく', () => {
    let yaw = 0
    for (let i = 0; i < 300; i++) yaw = stepBodyYaw(yaw, 50 * DEG, 50 * DEG, 1 / 60)
    expect(yaw).toBeCloseTo(50 * DEG - DEFAULT_BODY_YAW.followDeadzone, 3)
  })

  it('頭との差が上限を超えたらすぐ追いつく', () => {
    const next = stepBodyYaw(0, 0, 100 * DEG, 0)
    expect(next).toBeCloseTo(100 * DEG - DEFAULT_BODY_YAW.maxHeadTwist)
  })

  it('±π をまたいでも短い向きへ回る', () => {
    const next = stepBodyYaw(170 * DEG, -170 * DEG, -170 * DEG, 10)
    // 遊び 20° ちょうどの差なので動かない。逆回り（-340°）にはならない
    expect(Math.abs(wrapAngle(next - 170 * DEG))).toBeLessThan(1e-9)
    const far = stepBodyYaw(150 * DEG, -150 * DEG, -150 * DEG, 10)
    expect(wrapAngle(far - 150 * DEG)).toBeGreaterThan(0)
  })
})

describe('updateBodyYaw', () => {
  it('初回は頭の向きから始め、hips を Y 軸回りに回す', () => {
    const { vrm, hips } = createVRM()
    const yaw = updateBodyYaw(vrm, 30 * DEG, null, null, 1 / 60)
    expect(yaw).toBeCloseTo(30 * DEG)
    const forward = new Vector3(0, 0, 1).applyQuaternion(hips.quaternion)
    expect(Math.atan2(forward.x, forward.z)).toBeCloseTo(30 * DEG)
  })

  it('頭を回さずに体（両手）を回すと腰が追う', () => {
    const { vrm } = createVRM()
    updateBodyYaw(vrm, 0, null, null, 1 / 60)
    const { left, right } = handsFacing(90 * DEG)
    let yaw = 0
    for (let i = 0; i < 300; i++) yaw = updateBodyYaw(vrm, 30 * DEG, left, right, 1 / 60)
    expect(yaw).toBeGreaterThan(30 * DEG)
  })

  it('resetBodyYaw で頭の向きからやり直す', () => {
    const { vrm, hips } = createVRM()
    updateBodyYaw(vrm, 0, null, null, 1 / 60)
    resetBodyYaw(vrm)
    expect(hips.quaternion.w).toBeCloseTo(1)
    expect(updateBodyYaw(vrm, -45 * DEG, null, null, 1 / 60)).toBeCloseTo(-45 * DEG)
  })
})
