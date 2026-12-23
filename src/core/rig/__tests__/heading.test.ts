import { Euler, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { createHeadPose, resolveHeadPose } from '../heading'
import { DEG } from '../math'

/** 方位 yaw を向いてから、上下に pitch 傾けた頭（90° を越えてもよい）を、オイラー角にして渡す */
function resolve(yaw: number, pitch: number) {
  const rotation = new Quaternion()
    .setFromAxisAngle(new Vector3(0, 1, 0), yaw * DEG)
    .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch * DEG))
  const euler = new Euler().setFromQuaternion(rotation, 'YXZ')
  return { rotation, pose: resolveHeadPose(euler.y, euler.x, euler.z, createHeadPose()) }
}

describe('resolveHeadPose', () => {
  it('ふつうの向きでは、入力の角度と同じになる', () => {
    const pose = resolveHeadPose(50 * DEG, 30 * DEG, 15 * DEG, createHeadPose())
    expect(pose.yaw).toBeCloseTo(50 * DEG)
    expect(pose.pitch).toBeCloseTo(30 * DEG)
    expect(pose.roll).toBeCloseTo(15 * DEG)
  })

  it.each([
    60, 85, 90, 95, 110, -60, -90, -95,
  ])('上下に %d° 傾けても、方位は変わらない', (pitch) => {
    const { rotation, pose } = resolve(40, pitch)
    expect(pose.yaw).toBeCloseTo(40 * DEG, 4)
    expect(pose.pitch).toBeCloseTo(pitch * DEG, 4)
    expect(pose.roll).toBeCloseTo(0, 4)
    expect(pose.rotation.angleTo(rotation)).toBeLessThan(1e-3)
  })
})
