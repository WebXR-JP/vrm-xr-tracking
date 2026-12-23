import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { computeElbowDirection, computeForearmTwist, softenReach } from '../arm'
import { DEG } from '../math'

const elbow = (x: number, y: number, z: number, outward = 1) =>
  computeElbowDirection(new Vector3(x, y, z).normalize(), outward, new Vector3())

describe('computeElbowDirection', () => {
  it('気をつけでは肘が後ろ、前に出すと下を向く', () => {
    expect(elbow(0.1, -1, 0).z).toBeLessThan(-0.7)
    expect(elbow(0, 0, 1).y).toBeLessThan(-0.7)
  })

  it('左右で鏡像になる', () => {
    const left = elbow(0.3, -0.5, 0.6)
    const right = elbow(-0.3, -0.5, 0.6, -1)
    expect(right.x).toBeCloseTo(-left.x)
    expect(right.y).toBeCloseTo(left.y)
    expect(right.z).toBeCloseTo(left.z)
  })

  it('手が届く範囲では、手を少し動かしても肘が急に裏返らない', () => {
    let worst = { ratio: 0, at: new Vector3() }
    const step = 3 * DEG
    for (let el = -88; el <= 88; el += 4) {
      for (let az = -180; az < 180; az += 4) {
        const at = (e: number, a: number) =>
          new Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a))
        const dir = at(el * DEG, az * DEG)
        // 手が届かない向き（肩の高さより上の真後ろと、体の内側の後ろ）は除く
        const isBehind = dir.z < -0.6 && dir.y > -0.1 && dir.y < 0.7
        const isInwardBehind = dir.x < -0.2 && dir.z < 0.15 && dir.y > -0.1 && dir.y < 0.7
        if (isBehind || isInwardBehind) continue
        const base = computeElbowDirection(dir, 1, new Vector3())
        for (const [de, da] of [
          [step, 0],
          [0, step / Math.max(0.05, Math.cos(el * DEG))],
        ]) {
          const next = at(el * DEG + de, az * DEG + da)
          const ratio =
            base.angleTo(computeElbowDirection(next, 1, new Vector3())) / dir.angleTo(next)
          if (ratio > worst.ratio) worst = { ratio, at: dir }
        }
      }
    }
    expect(worst.ratio, JSON.stringify(worst)).toBeLessThan(5)
  })
})

describe('softenReach', () => {
  it('届く範囲ではそのまま、伸び切るところでは腕の長さを超えない', () => {
    expect(softenReach(0.3, 0.5)).toBeCloseTo(0.3)
    expect(softenReach(0.5, 0.5)).toBeLessThan(0.5)
    expect(softenReach(0.5, 0.5)).toBeGreaterThan(0.49)
    expect(softenReach(3, 0.5)).toBeLessThan(0.5)
  })
})

describe('computeForearmTwist', () => {
  it('ふだんのひねりは半分を持ち、±180° の境目では 0 になる', () => {
    expect(computeForearmTwist(80 * DEG)).toBeCloseTo(40 * DEG)
    expect(computeForearmTwist(179.9 * DEG)).toBeCloseTo(0, 2)
    expect(computeForearmTwist(-179.9 * DEG)).toBeCloseTo(0, 2)
  })
})
