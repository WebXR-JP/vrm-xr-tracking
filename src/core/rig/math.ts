import { Matrix4, Quaternion, Vector3 } from 'three'

export const DEG = Math.PI / 180

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** edge0〜edge1 を 0〜1 になめらかに写す */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

/** 角度を -π〜π に丸める */
export function normalizeAngle(angle: number): number {
  const twoPi = Math.PI * 2
  const wrapped = (((angle + Math.PI) % twoPi) + twoPi) % twoPi
  return wrapped - Math.PI
}

/** 臨界減衰のばねで current を target へ近づける（行き過ぎない）。角度は近い方へ回す */
export function smoothDampAngle(
  current: number,
  target: number,
  velocity: number,
  smoothTime: number,
  delta: number,
): { value: number; velocity: number } {
  const omega = 2 / Math.max(smoothTime, 1e-4)
  const x = omega * delta
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const change = -normalizeAngle(target - current)
  const temp = (velocity + omega * change) * delta
  return {
    value: normalizeAngle(current - change + (change + temp) * decay),
    velocity: (velocity - omega * temp) * decay,
  }
}

const _x = new Vector3()
const _y = new Vector3()
const _z = new Vector3()
const _matrix = new Matrix4()

/** 前 forward と、それにおおよそ直交する side から、直交する軸の向きを作る（forward が X、side が Y の側） */
function basisQuaternion(forward: Vector3, side: Vector3, out: Quaternion): Quaternion {
  _x.copy(forward).normalize()
  _y.copy(side).addScaledVector(_x, -side.dot(_x)).normalize()
  _z.crossVectors(_x, _y)
  return out.setFromRotationMatrix(_matrix.makeBasis(_x, _y, _z))
}

const _basisFrom = new Quaternion()

/** 骨の向き（dir）と曲がる側（side）の組を、from の組から to の組へ移す回転 */
export function rotationBetweenFrames(
  fromDir: Vector3,
  fromSide: Vector3,
  toDir: Vector3,
  toSide: Vector3,
  out: Quaternion,
): Quaternion {
  basisQuaternion(fromDir, fromSide, _basisFrom).invert()
  return basisQuaternion(toDir, toSide, out).multiply(_basisFrom)
}

/** q のうち axis（単位ベクトル）回りにひねっている角度（-π〜π） */
export function twistAngle(q: Quaternion, axis: Vector3): number {
  return normalizeAngle(2 * Math.atan2(q.x * axis.x + q.y * axis.y + q.z * axis.z, q.w))
}

const _bend = new Vector3()

/**
 * 2 本の骨（長さ l1・l2）の関節の位置を求める
 * @param toEnd 付け根から先端へのベクトル（長さは |l1 − l2| 〜 l1 + l2 の間にしておく）
 * @param pole 関節が張り出す向き（toEnd と平行でなければよい）
 * @returns 付け根から見た関節の位置（out）
 */
export function solveMiddleJoint(
  toEnd: Vector3,
  pole: Vector3,
  l1: number,
  l2: number,
  out: Vector3,
): Vector3 {
  const distance = toEnd.length()
  const along = clamp((l1 * l1 + distance * distance - l2 * l2) / (2 * distance), -l1, l1)
  const height = Math.sqrt(Math.max(0, l1 * l1 - along * along))
  out.copy(toEnd).divideScalar(distance)
  _bend.copy(pole).addScaledVector(out, -pole.dot(out)).normalize()
  return out.multiplyScalar(along).addScaledVector(_bend, height)
}
