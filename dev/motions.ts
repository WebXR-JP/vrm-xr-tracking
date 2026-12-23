import { Euler, Quaternion, Vector3 } from 'three'
import type { ControllerTransform } from '../src'
import { type Side, specWristQuat } from './poses'
import { computeHeadChange } from './simulation'

/** ある時刻のユーザーの頭と手（ワールド。基本はユーザーが -Z を向く） */
export interface MotionFrame {
  headPosition: Vector3
  headRotation: Quaternion
  hands: Record<Side, ControllerTransform | null>
  isMoving: boolean
  isSeated: boolean
}

export interface Motion {
  id: string
  label: string
  duration: number
  sample: (time: number) => MotionFrame
}

export const EYE_HEIGHT = 1.6
const DEG = Math.PI / 180

/** from 秒から to 秒にかけて、0〜1 になめらかに進む */
function ramp(time: number, from: number, to: number): number {
  const t = Math.min(1, Math.max(0, (time - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

type Vec3 = readonly [number, number, number]
/** 体から見た片手（右手。x は右、y は床からの高さ、z は前が -） */
interface HandSpec {
  position: Vec3
  finger: Vec3
  palm: Vec3
}

interface BodySpec {
  headYaw?: number
  headPitch?: number
  headRoll?: number
  headOffset?: Vec3
  /** 本当の体の向き（手はこれと一緒に回る） */
  bodyYaw?: number
  right?: HandSpec | null
  left?: HandSpec | null
  isMoving?: boolean
  isSeated?: boolean
}

const DOWN: HandSpec = { position: [0.24, 0.86, -0.02], finger: [0, -1, 0], palm: [-1, 0, 0] }
const READY: HandSpec = { position: [0.2, 1.08, -0.35], finger: [0, 0.1, -1], palm: [-1, -0.3, 0] }

function mixHand(a: HandSpec, b: HandSpec, t: number): HandSpec {
  const mix = (p: Vec3, q: Vec3): Vec3 => [
    p[0] + (q[0] - p[0]) * t,
    p[1] + (q[1] - p[1]) * t,
    p[2] + (q[2] - p[2]) * t,
  ]
  return {
    position: mix(a.position, b.position),
    finger: mix(a.finger, b.finger),
    palm: mix(a.palm, b.palm),
  }
}

function toFrame(spec: BodySpec): MotionFrame {
  const [x, y, z] = spec.headOffset ?? [0, 0, 0]
  const bodyQuat = new Quaternion().setFromEuler(new Euler(0, spec.bodyYaw ?? 0, 0))
  const hand = (side: Side, value: HandSpec | null): ControllerTransform | null => {
    if (!value) return null
    const mirror = (v: Vec3) => new Vector3(side === 'right' ? v[0] : -v[0], v[1], v[2])
    return {
      position: mirror(value.position)
        .applyQuaternion(bodyQuat)
        .add(new Vector3(x, 0, z)),
      rotation: specWristQuat(
        mirror(value.finger).normalize(),
        mirror(value.palm).normalize(),
      ).premultiply(bodyQuat),
      isHandTracking: true,
    }
  }
  const right = spec.right === undefined ? READY : spec.right
  return {
    headPosition: new Vector3(x, EYE_HEIGHT + y, z),
    headRotation: new Quaternion().setFromEuler(
      new Euler(-(spec.headPitch ?? 0), spec.headYaw ?? 0, spec.headRoll ?? 0, 'YXZ'),
    ),
    hands: {
      right: hand('right', right),
      left: hand('left', spec.left === undefined ? right : spec.left),
    },
    isMoving: spec.isMoving ?? false,
    isSeated: spec.isSeated ?? false,
  }
}

const motion = (
  id: string,
  label: string,
  duration: number,
  sample: (time: number) => BodySpec,
): Motion => ({ id, label, duration, sample: (time) => toFrame(sample(time)) })

export const MOTIONS: readonly Motion[] = [
  motion('turn', '体ごと右へ 90° → 後ろ', 5, (t) => {
    const yaw = -(ramp(t, 0.5, 1.2) * 90 + ramp(t, 2.8, 3.5) * 90) * DEG
    return { headYaw: yaw, bodyYaw: yaw }
  }),
  motion('look', '頭だけ横を見る（手は前のまま）', 5, (t) => ({
    headYaw: (ramp(t, 0.5, 1) * 65 - ramp(t, 3, 3.5) * 65) * DEG,
  })),
  motion('glance', '小さく見回す（±20°）', 4, (t) => ({
    headYaw: Math.sin(t * 5) * 20 * DEG,
    right: DOWN,
  })),
  motion('down', '下を向く', 4, (t) => {
    const headPitch = (ramp(t, 0.5, 1.5) - ramp(t, 3, 3.6)) * 80 * DEG
    return { headPitch, headOffset: computeHeadChange(headPitch, true).toArray(), right: DOWN }
  }),
  motion('under', '真下を越えてのぞき込む（95°）', 4, (t) => {
    const headPitch = (ramp(t, 0.5, 1.5) - ramp(t, 3, 3.6)) * 95 * DEG
    return { headPitch, headOffset: computeHeadChange(headPitch, true).toArray(), right: DOWN }
  }),
  motion('spin', '素早く回る（毎秒 540°）', 4, (t) => {
    const yaw = -Math.min(Math.max(t - 0.5, 0), 2) * 540 * DEG
    return { headYaw: yaw, bodyYaw: yaw, right: DOWN }
  }),
  motion('crouch', 'しゃがむ', 5, (t) => {
    const k = ramp(t, 0.5, 2) - ramp(t, 3.5, 4.5)
    const hand: HandSpec = { ...READY, position: [0.2, 1.08 - 0.65 * k, -0.35] }
    return { headOffset: [0, -0.75 * k, -0.1 * k], headPitch: 10 * k * DEG, right: hand }
  }),
  motion('step', '部屋の中で横と前へ動く', 5, (t) => ({
    headOffset: [ramp(t, 0.5, 1.5) * 0.5, 0, -ramp(t, 2.5, 3.5) * 0.6],
    right: DOWN,
  })),
  motion('arms', '気をつけ → 前 → 横 → 上 → 腕組み', 6, (t) => {
    const forward: HandSpec = { position: [0.18, 1.35, -0.6], finger: [0, 0, -1], palm: [0, -1, 0] }
    const side: HandSpec = { position: [0.75, 1.42, 0], finger: [1, 0, 0], palm: [0, -1, 0] }
    const up: HandSpec = { position: [0.25, 1.95, -0.05], finger: [0, 1, 0], palm: [0, 0, -1] }
    const crossed: HandSpec = {
      position: [-0.12, 1.2, -0.28],
      finger: [-1, 0.2, 0],
      palm: [0, 0, 1],
    }
    let hand = mixHand(DOWN, forward, ramp(t, 0.5, 1))
    hand = mixHand(hand, side, ramp(t, 1.7, 2.2))
    hand = mixHand(hand, up, ramp(t, 2.9, 3.4))
    hand = mixHand(hand, crossed, ramp(t, 4.1, 4.9))
    return { right: hand }
  }),
  motion('walk', '歩いて止まる（途中で横を向く。走りの VRMA が要る）', 6, (t) => ({
    headYaw: ramp(t, 2, 2.4) * 60 * DEG,
    isMoving: t > 0.8 && t < 4,
    right: DOWN,
  })),
  motion('sit', '座って横を見る（座りの VRMA が要る）', 5, (t) => ({
    headYaw: (ramp(t, 2, 2.6) - ramp(t, 3.6, 4.2)) * 60 * DEG,
    isSeated: t > 0.8 && t < 4.4,
  })),
  motion('lost', '手を見失う', 4, (t) => ({
    right: t > 1 && t < 3 ? null : { ...READY, position: [0.2, 1.35, -0.35] },
    left: READY,
  })),
]
