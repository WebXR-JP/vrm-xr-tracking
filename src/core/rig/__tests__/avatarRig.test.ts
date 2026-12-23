import { Euler, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { applyHandRotationFromTransform } from '../../armIK'
import type { ControllerTransform } from '../../types'
import { AvatarRig, type AvatarRigInput } from '../avatarRig'
import { DEG, normalizeAngle } from '../math'
import { createTestVRM } from './testSkeleton'

const FRAME = 1 / 72

const input = (overrides: Partial<AvatarRigInput> = {}): AvatarRigInput => ({
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  headOffset: new Vector3(),
  leftHand: null,
  rightHand: null,
  isMoving: false,
  seatedHipsHeight: null,
  ...overrides,
})

const wristAt = (x: number, y: number, z: number, rotation = new Quaternion()) =>
  ({ position: new Vector3(x, y, z), rotation, isHandTracking: true }) as ControllerTransform

function run(rig: AvatarRig, value: AvatarRigInput, seconds: number, onFrame?: () => void) {
  for (let t = 0; t < seconds; t += FRAME) {
    rig.beforeAnimation()
    rig.update(value, FRAME)
    onFrame?.()
  }
}

describe('AvatarRig: 体の向き', () => {
  it('少し見回しただけでは体を回さない', () => {
    const { vrm } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    run(rig, input({ headYaw: 20 * DEG }), 0.3)
    expect(rig.currentBodyYaw).toBeCloseTo(0)
  })

  it('横を向いたら体も回り、頭の向きに追いつく', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    run(rig, input({ headYaw: 90 * DEG }), 1)
    expect(rig.currentBodyYaw).toBeCloseTo(90 * DEG, 1)
    const hips = new Euler().setFromQuaternion(get('hips').quaternion, 'YXZ')
    expect(hips.y).toBeCloseTo(rig.currentBodyYaw)
  })

  it('小さなずれでも、向き続けたら体がそろう', () => {
    const { vrm } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    run(rig, input({ headYaw: 20 * DEG }), 1.5)
    expect(rig.currentBodyYaw).toBeCloseTo(20 * DEG, 1)
  })

  it('真後ろをまたいで回っても、近い方へ回り、ねじれは上限を超えない', () => {
    const { vrm } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    let previous = rig.currentBodyYaw
    for (let degrees = 0; degrees < 720; degrees += 4) {
      const headYaw = normalizeAngle(degrees * DEG)
      rig.update(input({ headYaw }), FRAME)
      expect(Math.abs(normalizeAngle(headYaw - rig.currentBodyYaw))).toBeLessThan(70.01 * DEG)
      // 逆へ回ったり、1 フレームで大きく跳んだりしない
      const moved = normalizeAngle(rig.currentBodyYaw - previous)
      expect(moved).toBeGreaterThan(-1e-6)
      expect(moved).toBeLessThan(12 * DEG)
      previous = rig.currentBodyYaw
    }
  })

  it('手を前に構えたまま横を見ても、体は横を向く', () => {
    const { vrm } = createTestVRM()
    const rig = new AvatarRig(vrm)
    const hands = { leftHand: wristAt(0.2, 1.2, 0.35), rightHand: wristAt(-0.2, 1.2, 0.35) }
    run(rig, input(hands), 0.1)
    run(rig, input({ ...hands, headYaw: 60 * DEG }), 2)
    expect(rig.currentBodyYaw).toBeGreaterThan(35 * DEG)
    expect(rig.currentBodyYaw).toBeLessThan(60 * DEG)
  })

  it.each([95, -95])('頭を上下に %d° 傾けて真下・真上を越えても、体は回らない', (degrees) => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    for (let i = 0; i <= 144; i++) {
      const pitch = Math.min(1, i / 72) * degrees * DEG
      const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch)
      const euler = new Euler().setFromQuaternion(rotation, 'YXZ')
      rig.update(input({ headYaw: euler.y, headPitch: euler.x, headRoll: euler.z }), FRAME)
      expect(Math.abs(rig.currentBodyYaw)).toBeLessThan(1e-3)
      expect(Math.abs(get('chest').quaternion.y)).toBeLessThan(1e-3)
    }
  })

  it('座っている間は体を座席の正面に向ける', () => {
    const { vrm } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input({ headYaw: 80 * DEG }), 0.5)
    run(rig, input({ headYaw: 80 * DEG, seatedHipsHeight: 0.5 }), 1)
    expect(rig.currentBodyYaw).toBeCloseTo(0, 1)
  })
})

describe('AvatarRig: 頭と腰', () => {
  const poses = [
    [0, 0, 0],
    [50, 20, 10],
    [-120, 60, -15],
    [170, -40, 20],
  ] as const

  it.each(
    poses,
  )('頭の向きは入力と一致し、目はカメラの位置に来る（yaw %i・pitch %i・roll %i）', (y, p, r) => {
    const { vrm, get, worldPos, scene } = createTestVRM()
    const rig = new AvatarRig(vrm, { torsoBend: { pullBack: 0, kneeDrop: 0 } })
    const restEye = worldPos('leftEye').add(worldPos('rightEye')).multiplyScalar(0.5)
    const headOffset = new Vector3(0.1, -0.3, 0.05)
    run(rig, input({ headYaw: y * DEG, headPitch: p * DEG, headRoll: r * DEG, headOffset }), 1)
    scene.updateMatrixWorld(true)
    const expected = new Quaternion().setFromEuler(new Euler(p * DEG, y * DEG, r * DEG, 'YXZ'))
    expect(get('head').getWorldQuaternion(new Quaternion()).angleTo(expected)).toBeLessThan(1e-3)
    const eye = worldPos('leftEye').add(worldPos('rightEye')).multiplyScalar(0.5)
    expect(eye.distanceTo(restEye.add(headOffset))).toBeLessThan(1e-3)
  })

  it('upperChest・neck・鎖骨・目の無いアバターでも頭の向きが一致する', () => {
    const { vrm, get, scene } = createTestVRM([
      'upperChest',
      'neck',
      'leftShoulder',
      'rightShoulder',
      'leftEye',
      'rightEye',
    ])
    const rig = new AvatarRig(vrm)
    run(rig, input({ headYaw: 1, headPitch: 0.5, leftHand: wristAt(0.3, 1.2, 0.2) }), 0.5)
    scene.updateMatrixWorld(true)
    const expected = new Quaternion().setFromEuler(new Euler(0.5, 1, 0, 'YXZ'))
    expect(get('head').getWorldQuaternion(new Quaternion()).angleTo(expected)).toBeLessThan(1e-3)
  })

  it('頭の位置がまだ分からない間は、腰を動かさない', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input({ headOffset: null, headPitch: 1 }), 0.2)
    expect(get('hips').position.toArray()).toEqual([0, 0.92, 0])
  })
})

describe('AvatarRig: 腕', () => {
  it('手首が目標に届き、向きは今までの計算と一致する（体が回っていても、位置・縮尺のある場所でも）', () => {
    const { vrm, scene, worldPos, get } = createTestVRM()
    scene.position.set(3, 1, -2)
    scene.rotation.y = 0.7
    scene.scale.setScalar(1.2)
    scene.updateMatrixWorld(true)
    const rig = new AvatarRig(vrm)
    const toWorld = (x: number, y: number, z: number) => scene.localToWorld(new Vector3(x, y, z))
    const rotation = new Quaternion().setFromEuler(new Euler(0.3, 2, -0.4))
    const left = { ...wristAt(0, 0, 0, rotation), position: toWorld(0.35, 1.2, 0.2) }
    const right = { ...wristAt(0, 0, 0, rotation), position: toWorld(-0.3, 1.4, 0.25) }
    run(rig, input({ headYaw: 0.4, leftHand: left, rightHand: right }), 1)
    expect(worldPos('leftHand').distanceTo(left.position)).toBeLessThan(2e-3)
    expect(worldPos('rightHand').distanceTo(right.position)).toBeLessThan(2e-3)

    const actual = get('leftHand').getWorldQuaternion(new Quaternion())
    applyHandRotationFromTransform(vrm, left, right)
    const legacy = get('leftHand').getWorldQuaternion(new Quaternion())
    expect(actual.angleTo(legacy)).toBeLessThan(1e-3)
  })

  it('コントローラーでは、握りの中心（手首から中指の付け根の 75%）が目標に来る', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    const grip = { ...wristAt(0.3, 1.2, 0.25), isHandTracking: false }
    run(rig, input({ leftHand: grip }), 0.5)
    const palm = worldPos('leftHand').lerp(worldPos('leftMiddleProximal'), 0.75)
    expect(palm.distanceTo(grip.position)).toBeLessThan(2e-3)
  })

  it('手が見えないときは腕を下ろし、見失ったときも跳ばずに下ろす', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input({ leftHand: wristAt(0.2, 1.4, 0.35) }), 0.3)
    expect(worldPos('rightHand').y).toBeLessThan(0.95)
    let previous = worldPos('leftHand')
    run(rig, input(), 0.6, () => {
      const current = worldPos('leftHand')
      expect(current.distanceTo(previous)).toBeLessThan(0.06)
      previous = current
    })
    expect(worldPos('leftHand').y).toBeLessThan(0.95)
    expect(worldPos('leftHand').x).toBeCloseTo(-worldPos('rightHand').x)
  })
})

describe('AvatarRig: 脚', () => {
  const FLOOR = 0.08

  it('少し体を揺らしただけでは、足が動かない', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    const before = worldPos('leftFoot')
    run(rig, input({ headOffset: new Vector3(0.06, 0, 0) }), 0.3)
    expect(worldPos('leftFoot').distanceTo(before)).toBeLessThan(0.01)
  })

  it('体が回ったら片足ずつ踏み替え、最後は体の下にそろう', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    let hasStepped = false
    run(rig, input({ headYaw: 90 * DEG }), 2.5, () => {
      const left = worldPos('leftFoot').y - FLOOR
      const right = worldPos('rightFoot').y - FLOOR
      if (Math.max(left, right) > 0.03) hasStepped = true
      // 両足が同時に高く浮かない
      expect(Math.min(left, right)).toBeLessThan(0.045)
    })
    expect(hasStepped).toBe(true)
    // 体は +X を向くので、左足は右足より -Z の側に来る
    expect(worldPos('leftFoot').z - worldPos('rightFoot').z).toBeCloseTo(-0.16, 2)
    expect(Math.abs(worldPos('leftFoot').x - worldPos('rightFoot').x)).toBeLessThan(0.03)
    expect(worldPos('leftFoot').y).toBeCloseTo(FLOOR, 2)
  })

  it('素早く回り続けても、太ももが急に裏返らない', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    let previous: Quaternion | null = null
    for (let i = 0; i < 216; i++) {
      const headYaw = normalizeAngle(i * FRAME * 540 * DEG)
      rig.update(input({ headYaw, headOffset: new Vector3(0, -0.1, 0) }), FRAME)
      const thigh = get('hips').quaternion.clone().multiply(get('leftUpperLeg').quaternion)
      if (previous) expect(thigh.angleTo(previous)).toBeLessThan(30 * DEG)
      previous = thigh
    }
  })

  it.each([0.02, 0.1, 0.3, 0.6])('頭が %d m 下がっても足は床に残り、膝は前へ曲がる', (drop) => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input({ headOffset: new Vector3(0, -drop, 0) }), 0.5)
    expect(Math.abs(worldPos('leftFoot').y - FLOOR)).toBeLessThan(0.018)
    const middle = worldPos('leftUpperLeg').lerp(worldPos('leftFoot'), 0.5)
    expect(worldPos('leftLowerLeg').z).toBeGreaterThan(middle.z)
  })

  it('少し下を向いただけでは踏み替えず、深く向いたら足も腰に付いて下がる', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    const before = worldPos('leftFoot')
    run(rig, input({ headPitch: 20 * DEG }), 1.5, () => {
      expect(worldPos('leftFoot').distanceTo(before)).toBeLessThan(0.02)
    })
    run(rig, input({ headPitch: 80 * DEG }), 2)
    const foot = worldPos('leftFoot').z
    expect(foot).toBeLessThan(before.z - 0.05)
    expect(foot).toBeGreaterThan(worldPos('leftUpperLeg').z)
  })

  it('頭の位置が 1 フレーム分からなくても、体は前の位置に残る。reset すると忘れる', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input({ headOffset: new Vector3(0.1, 0, 0) }), 0.1)
    const x = get('hips').position.x
    expect(x).toBeCloseTo(0.1)
    get('hips').position.x = 0
    rig.update(input({ headOffset: null }), FRAME)
    expect(get('hips').position.x).toBeCloseTo(x)
    rig.reset()
    get('hips').position.x = 0
    rig.update(input({ headOffset: null }), FRAME)
    expect(get('hips').position.x).toBe(0)
  })

  it('reset しても、アニメーションが書いた脚（止まった座りのポーズ）は失わない', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    const sitting = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -1.4)
    get('leftUpperLeg').quaternion.copy(sitting)
    rig.update(input({ seatedHipsHeight: 0.5 }), FRAME)
    rig.reset()
    get('leftUpperLeg').quaternion.identity() // キャリブレーションが姿勢を戻す
    rig.beforeAnimation()
    rig.update(input({ seatedHipsHeight: 0.5 }), FRAME)
    expect(get('leftUpperLeg').quaternion.angleTo(sitting)).toBeCloseTo(0)
  })

  it('横へ動くときは、動く側の足から出す', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    run(rig, input({ headOffset: new Vector3(0.15, 0, 0) }), 0.15)
    expect(worldPos('leftFoot').x).toBeGreaterThan(0.12)
    expect(worldPos('rightFoot').x).toBeCloseTo(-0.08, 1)
  })

  it('移動中は歩きのクリップの足に合わせ、止まったら足を下ろしてそろえる', () => {
    const { vrm, get, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    const walk = (value: AvatarRigInput, seconds: number) => {
      for (let t = 0; t < seconds; t += FRAME) {
        rig.beforeAnimation()
        get('leftUpperLeg').quaternion.setFromEuler(new Euler(-0.5, 0, 0))
        get('leftLowerLeg').quaternion.setFromEuler(new Euler(0.6, 0, 0))
        rig.update(value, FRAME)
      }
    }
    walk(input({ isMoving: true }), 0.5)
    expect(worldPos('leftFoot').z).toBeGreaterThan(0.1)
    expect(worldPos('leftFoot').y).toBeGreaterThan(FLOOR + 0.02)
    run(rig, input(), 1.5)
    expect(worldPos('leftFoot').z).toBeCloseTo(worldPos('rightFoot').z, 2)
    expect(worldPos('leftFoot').y).toBeCloseTo(FLOOR, 2)
  })

  it('座っている間は脚に触らず、腰の高さを渡した値にする', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.2)
    const sitting = new Quaternion().setFromEuler(new Euler(-1.5, 0, 0))
    rig.beforeAnimation()
    get('leftUpperLeg').quaternion.copy(sitting)
    // 2 フレーム目からはミキサーが書き直さなくても、座りのポーズのまま
    run(rig, input({ seatedHipsHeight: 0.5, headOffset: new Vector3(0, -0.4, 0) }), 0.01)
    expect(get('hips').position.y).toBeCloseTo(0.5)
  })

  it('beforeAnimation は、IK が書く前の脚の回転に戻す', () => {
    const { vrm, get } = createTestVRM()
    const rig = new AvatarRig(vrm)
    const animated = new Quaternion().setFromEuler(new Euler(-0.3, 0, 0))
    get('leftUpperLeg').quaternion.copy(animated)
    rig.update(input({ headOffset: new Vector3(0, -0.4, 0) }), FRAME)
    expect(get('leftUpperLeg').quaternion.angleTo(animated)).toBeGreaterThan(0.1)
    rig.beforeAnimation()
    expect(get('leftUpperLeg').quaternion.angleTo(animated)).toBeLessThan(1e-6)
  })

  it('部屋の中を歩いた分を vrm.scene の移動で渡しても、頭の動きで渡したときと同じ姿勢になる', () => {
    const byHead = createTestVRM()
    const byRoot = createTestVRM()
    byRoot.scene.rotation.y = 40 * DEG
    byRoot.scene.scale.setScalar(0.8)
    const headRig = new AvatarRig(byHead.vrm)
    const rootRig = new AvatarRig(byRoot.vrm)
    for (let i = 0; i < 200; i++) {
      const walked = new Vector3(0.3, 0, 1).multiplyScalar(Math.min(i / 100, 1))
      headRig.update(input({ headOffset: walked }), FRAME)
      byRoot.scene.position
        .copy(walked)
        .multiplyScalar(0.8)
        .applyQuaternion(byRoot.scene.quaternion)
      rootRig.update(input(), FRAME)
      for (const name of ['hips', 'leftFoot', 'rightFoot', 'leftLowerLeg', 'rightLowerLeg']) {
        const expected = byHead.worldPos(name)
        const actual = byRoot.worldPos(name)
        expected.multiplyScalar(0.8).applyQuaternion(byRoot.scene.quaternion)
        expect(actual.distanceTo(expected)).toBeLessThan(1e-4)
      }
    }
  })

  it('浮いている間は足を床に残さず、向きを変えても踏み替えずに付いていく', () => {
    const { vrm, scene, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input({ isAirborne: true }), 0.5)
    const height = worldPos('leftFoot').y
    run(rig, input({ isAirborne: true, headYaw: 60 * DEG }), 1, () => {
      scene.position.x += 5 * FRAME
      expect(Math.abs(worldPos('leftFoot').y - height)).toBeLessThan(0.01)
      expect(Math.abs(worldPos('leftFoot').x - scene.position.x)).toBeLessThan(0.2)
    })
  })

  it('遠くへ移ったら、踏み替えずに足を移す', () => {
    const { vrm, worldPos } = createTestVRM()
    const rig = new AvatarRig(vrm)
    run(rig, input(), 0.1)
    rig.update(input({ headOffset: new Vector3(5, 0, 0) }), FRAME)
    expect(worldPos('leftFoot').x).toBeCloseTo(5.08, 1)
  })
})
