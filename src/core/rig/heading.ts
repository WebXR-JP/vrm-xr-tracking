import { Euler, Quaternion, Vector3 } from 'three'
import { clamp, DEG, smoothstep, twistAngle } from './math.js'

/** 頭の向き。rotation は入力どおりの回転、ほかは体や背骨をどう付いていかせるかに使う角度（rad） */
export interface HeadPose {
  rotation: Quaternion
  /** 頭が向いている方位 */
  yaw: number
  /** その方位から見た上下（下向きが正）。真下を越えると 90° より大きくなる */
  pitch: number
  roll: number
}

export const createHeadPose = (): HeadPose => ({
  rotation: new Quaternion(),
  yaw: 0,
  pitch: 0,
  roll: 0,
})

/** 頭がこの角度より深く上下を向いたら、方位を求めるのに頭の上の向きも使い始める */
const UP_BLEND_START = Math.sin(50 * DEG)

const X_AXIS = new Vector3(1, 0, 0)
const Y_AXIS = new Vector3(0, 1, 0)
const Z_AXIS = new Vector3(0, 0, 1)
const _euler = new Euler()
const _forward = new Vector3()
const _up = new Vector3()
const _rest = new Quaternion()
const _turn = new Quaternion()

/**
 * 頭の yaw・pitch・roll（YXZ のオイラー角）を、真上・真下を越えても跳ばない角度に直す
 *
 * オイラー角の yaw は、真下を少し越えただけで 180° 反転し、真下の近くでは少し首をかしげただけで大きく動く。
 * そのまま体を付いていかせると、足元をのぞき込んだときに体が後ろを向く。
 * 真下を向いたときは頭の上、真上を向いたときは頭の上の逆が、頭の向いている方位を指すので、それを混ぜて方位を求める
 */
export function resolveHeadPose(yaw: number, pitch: number, roll: number, out: HeadPose): HeadPose {
  out.rotation.setFromEuler(_euler.set(pitch, yaw, roll, 'YXZ'))
  _forward.copy(Z_AXIS).applyQuaternion(out.rotation)
  _up.copy(Y_AXIS).applyQuaternion(out.rotation)
  const upWeight = -Math.sign(_forward.y) * smoothstep(UP_BLEND_START, 1, Math.abs(_forward.y))
  out.yaw = Math.atan2(_forward.x + _up.x * upWeight, _forward.z + _up.z * upWeight)

  // 残りの回転を、その方位から見た上下と首かしげに分ける
  _rest.copy(out.rotation).premultiply(_turn.setFromAxisAngle(Y_AXIS, -out.yaw))
  const down = clamp(-_forward.y, -1, 1)
  out.pitch = Math.atan2(down, _forward.x * Math.sin(out.yaw) + _forward.z * Math.cos(out.yaw))
  _rest.premultiply(_turn.setFromAxisAngle(X_AXIS, -out.pitch))
  out.roll = twistAngle(_rest, Z_AXIS)
  return out
}
