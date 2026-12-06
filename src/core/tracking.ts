import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm'
import { type Object3D, Quaternion, Vector3 } from 'three'
import {
  applyKneeBend,
  computeTorsoBendProgress,
  DEFAULT_LEG_LENGTH,
  DEFAULT_TORSO_BEND,
  KNEE_BEND_DEADZONE,
  type TorsoBendConfig,
} from './vrIK.js'
import { HEAD_TO_EYE_OFFSET } from './xrOrigin.js'

/**
 * 腰を下げてよい量の上限（脚の長さに対する比率）。ボタンのしゃがみ（原点を下げる）と実際の
 * しゃがみが重なると、頭の下がり幅が脚の長さを超えて腰が床より下へ沈むので、ここで止める
 */
export const MAX_HIPS_DROP_RATIO = 0.85

/** 頭の上下の変化量を、腰が床を突き抜けない範囲に丸める */
export function clampHipsDropY(headChangeY: number, legLength: number): number {
  return Math.max(headChangeY, -legLength * MAX_HIPS_DROP_RATIO)
}

// 急な位置変化のしきい値（1フレームで10cm以上の変化はテレポート/ジャンプと判定）
// 0.1m/frame × 72fps = 7.2 m/s — 自然な頭の動きでは到達しない速度
export const HEAD_CHANGE_THRESHOLD = 0.1

/**
 * フレーム間の移動量がしきい値を超えているか判定
 * 急な位置変化（移動/ジャンプなど）を検出する
 */
export function isRapidPositionChange(
  currentPos: Vector3,
  prevPos: Vector3 | null,
  threshold: number = HEAD_CHANGE_THRESHOLD,
): boolean {
  if (!prevPos) return false
  return currentPos.clone().sub(prevPos).length() > threshold
}

/**
 * node のローカルの点 localPoint が、いまの姿勢で hips の原点からどこにあるかを求める
 * （hips の親の座標軸で。hips 自身の回転も含める）
 * ワールド行列は使わず、親をたどって回転と位置を重ねる（行列の更新に頼らない）
 * @returns node が hips の下に無ければ false（out は使えない）
 */
export function computePosedOffsetFromHips(
  node: Object3D,
  localPoint: Vector3,
  hips: Object3D,
  out: Vector3,
): boolean {
  out.copy(localPoint)
  let current: Object3D | null = node
  while (current && current !== hips) {
    out.applyQuaternion(current.quaternion).add(current.position)
    current = current.parent
  }
  if (!current) return false
  // 腰の位置は求めたいもの（腰を置く場所）なので足さず、回転だけ掛ける
  out.applyQuaternion(hips.quaternion)
  return true
}

/**
 * computePosedOffsetFromHips の基本姿勢（全ボーンの回転なし）版
 * 正規化ボーンは基本姿勢の回転が単位なので、position を足すだけでよい。姿勢に依らない
 * @returns node が hips の下に無ければ false（out は使えない）
 */
export function computeRestOffsetFromHips(
  node: Object3D,
  localPoint: Vector3,
  hips: Object3D,
  out: Vector3,
): boolean {
  out.copy(localPoint)
  let current: Object3D | null = node
  while (current && current !== hips) {
    out.add(current.position)
    current = current.parent
  }
  return current !== null
}

const ZERO = new Vector3()
const _eyeHeadLocal = new Vector3()
const _eyeOtherSide = new Vector3()
const _eyePosed = new Vector3()
const _eyeRest = new Vector3()
const _restHipsPos = new Vector3()
const _restEyeOffset = new Vector3()
const _restEyeRightOffset = new Vector3()
const _restBoneOffset = new Vector3()
const _ancestorOffset = new Vector3()
const _restEyePos = new Vector3()

function addHipsAncestorOffset(hips: Object3D, scene: Object3D, out: Vector3): void {
  let ancestor = hips.parent
  _ancestorOffset.set(0, 0, 0)
  while (ancestor) {
    if (ancestor === scene) {
      out.add(_ancestorOffset)
      return
    }
    _ancestorOffset.add(ancestor.position)
    ancestor = ancestor.parent
  }
}

/**
 * アバターの基本姿勢（直立）における `hips` ボーンの基準位置を取得する。
 * `normalizedRestPose` が存在する場合はしゃがみ等で移動した後の現在位置に影響されず基本姿勢の位置を返す。
 *
 * @param vrm - 対象の VRM モデル。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns `hips` の基本姿勢位置（親ボーンローカル座標、m）。`hips` が取得できない場合は `null`。
 */
export function getAvatarRestHipsPosition(vrm: VRM, out: Vector3 = new Vector3()): Vector3 | null {
  const restPos = vrm.humanoid?.normalizedRestPose?.hips?.position
  if (restPos && restPos.length >= 3) {
    return out.set(restPos[0], restPos[1], restPos[2])
  }
  const hips = vrm.humanoid?.getNormalizedBoneNode('hips')
  if (!hips) return null
  return out.copy(hips.position)
}

/**
 * アバターの基本姿勢（直立・足元 `y = 0`）での目の位置を `vrm.scene` ローカル座標（m）で返す。
 * 現在のボーン回転・しゃがみ変位・`vrm.scene` のワールド変換には依存しない。
 *
 * @param vrm - 対象の VRM モデル。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns `vrm.scene` ローカルの目位置（m）。目ボーンと `head` ボーンがいずれも無い場合は `null`。
 */
export function getAvatarRestEyePosition(vrm: VRM, out: Vector3 = new Vector3()): Vector3 | null {
  const hips = vrm.humanoid?.getNormalizedBoneNode('hips')
  const leftEye = vrm.humanoid?.getNormalizedBoneNode('leftEye')
  const rightEye = vrm.humanoid?.getNormalizedBoneNode('rightEye')
  const head = vrm.humanoid?.getNormalizedBoneNode('head')

  if (hips) {
    let hasOffset = false
    if (
      leftEye &&
      rightEye &&
      computeRestOffsetFromHips(leftEye, ZERO, hips, _restEyeOffset) &&
      computeRestOffsetFromHips(rightEye, ZERO, hips, _restEyeRightOffset)
    ) {
      _restEyeOffset.add(_restEyeRightOffset).multiplyScalar(0.5)
      hasOffset = true
    } else if (head) {
      _eyeHeadLocal.set(0, HEAD_TO_EYE_OFFSET, 0)
      hasOffset = computeRestOffsetFromHips(head, _eyeHeadLocal, hips, _restEyeOffset)
    }

    if (hasOffset) {
      const restHips = getAvatarRestHipsPosition(vrm, _restHipsPos)
      if (restHips) {
        out.copy(restHips).add(_restEyeOffset)
        addHipsAncestorOffset(hips, vrm.scene, out)
        return out
      }
    }
  }

  // フォールバック: hips 不在または目・頭ボーンが hips 配下にない簡易モック等
  if (leftEye && rightEye) {
    vrm.scene.updateWorldMatrix(true, false)
    leftEye.updateWorldMatrix(true, false)
    rightEye.updateWorldMatrix(true, false)
    leftEye.getWorldPosition(out)
    rightEye.getWorldPosition(_restEyeRightOffset)
    out.add(_restEyeRightOffset).multiplyScalar(0.5)
    return vrm.scene.worldToLocal(out)
  }

  if (head) {
    vrm.scene.updateWorldMatrix(true, false)
    head.updateWorldMatrix(true, false)
    head.getWorldPosition(out)
    vrm.scene.worldToLocal(out)
    out.y += HEAD_TO_EYE_OFFSET
    return out
  }

  return null
}

/**
 * アバターの基本姿勢（直立・足元 `y = 0`）における指定ボーンの位置を `vrm.scene` ローカル座標（m）で返す。
 * 現在のボーン回転・しゃがみ変位・`vrm.scene` のワールド変換には依存しない。
 *
 * @param vrm - 対象の VRM モデル。
 * @param boneName - 計測する正規化ボーン名。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns `vrm.scene` ローカルのボーン位置（m）。対象ボーンが存在しない場合は `null`。
 */
export function getAvatarRestBonePosition(
  vrm: VRM,
  boneName: VRMHumanBoneName,
  out: Vector3 = new Vector3(),
): Vector3 | null {
  const bone = vrm.humanoid?.getNormalizedBoneNode(boneName)
  if (!bone) return null

  const hips = vrm.humanoid?.getNormalizedBoneNode('hips')
  if (hips && computeRestOffsetFromHips(bone, ZERO, hips, _restBoneOffset)) {
    const restHips = getAvatarRestHipsPosition(vrm, _restHipsPos)
    if (restHips) {
      out.copy(restHips).add(_restBoneOffset)
      addHipsAncestorOffset(hips, vrm.scene, out)
      return out
    }
  }

  // フォールバック: hips 不在または対象ボーンが hips 配下にない簡易モック等
  vrm.scene.updateWorldMatrix(true, false)
  bone.updateWorldMatrix(true, false)
  bone.getWorldPosition(out)
  return vrm.scene.worldToLocal(out)
}

/**
 * WebXR 参照空間のフロア基準カメラワールド位置から、基本姿勢の目位置に対する頭の相対移動量
 * （`vrm.scene` ローカル座標、m）を求める。
 * キャリブレーションを行わず、空間スケール適用後のカメラ位置と基本姿勢の目位置の差をそのまま返す。
 *
 * @param vrm - 対象の VRM モデル。
 * @param cameraWorldPosition - ワールド空間での XR カメラ位置（m）。
 * @param out - 結果を書き込む先。省略時は新規生成する。
 * @returns {@link updateHipsFromHeadTracking} の `relativeHeadChange` にそのまま渡せる差分ベクトル。計算不能時は `null`。
 */
export function computeHeadOffsetFromRestPose(
  vrm: VRM,
  cameraWorldPosition: Vector3,
  out: Vector3 = new Vector3(),
): Vector3 | null {
  const restEye = getAvatarRestEyePosition(vrm, _restEyePos)
  if (!restEye) return null
  vrm.scene.updateWorldMatrix(true, false)
  return vrm.scene.worldToLocal(out.copy(cameraWorldPosition)).sub(restEye)
}

/**
 * 腰から見た目の位置を、いまの姿勢（outPosed）と基本姿勢（outRest）で求める
 * 目のボーンが両方あればその中点（頭の中心で回るように）、無ければ head のローカルで上へ HEAD_TO_EYE_OFFSET
 * @returns head も無い・hips の下に無いときは false
 */
function computeEyeOffsetsFromHips(
  vrm: VRM,
  hips: Object3D,
  outPosed: Vector3,
  outRest: Vector3,
): boolean {
  const leftEye = vrm.humanoid?.getNormalizedBoneNode('leftEye')
  const rightEye = vrm.humanoid?.getNormalizedBoneNode('rightEye')
  if (leftEye && rightEye) {
    if (!computePosedOffsetFromHips(leftEye, ZERO, hips, outPosed)) return false
    if (!computePosedOffsetFromHips(rightEye, ZERO, hips, _eyeOtherSide)) return false
    outPosed.add(_eyeOtherSide).multiplyScalar(0.5)
    computeRestOffsetFromHips(leftEye, ZERO, hips, outRest)
    computeRestOffsetFromHips(rightEye, ZERO, hips, _eyeOtherSide)
    outRest.add(_eyeOtherSide).multiplyScalar(0.5)
    return true
  }

  const head = vrm.humanoid?.getNormalizedBoneNode('head')
  if (!head) return false
  _eyeHeadLocal.set(0, HEAD_TO_EYE_OFFSET, 0)
  if (!computePosedOffsetFromHips(head, _eyeHeadLocal, hips, outPosed)) return false
  computeRestOffsetFromHips(head, _eyeHeadLocal, hips, outRest)
  return true
}

const _headQuatFromHips = new Quaternion()
const _headForward = new Vector3()
const _headUp = new Vector3()

/** 水平成分がこれより短ければ、頭の方位が決まらないとみなして引かない */
const MIN_PULL_BACK_DIRECTION = 1e-6

/**
 * 頭のボーンのいまの向きから、下を向いた進み具合（computeTorsoBendProgress、0〜1）と、
 * 体を引く向き（hips の親の座標軸の水平の単位ベクトル。Y は 0）を求める
 * applyUpperBodyRotation の後に呼ぶ前提。
 * 引く向きは頭の前 f と頭の上 u を足したものの水平成分の逆。真下を向くと f の水平成分は消えるが
 * u が前を向くので、0〜90° のどこでも頭が向いている方位が取れる
 * @param outDirection 引く向き。方位が決まらないときは 0
 * @returns 進み具合。head が無い・hips の下に無いときは 0
 */
function computeLookDown(
  vrm: VRM,
  hips: Object3D,
  torsoBend: TorsoBendConfig,
  outDirection: Vector3,
): number {
  outDirection.set(0, 0, 0)
  const head = vrm.humanoid?.getNormalizedBoneNode('head')
  if (!head) return 0

  // head から hips まで回転だけ重ねる（hips の回転も含める）
  const q = _headQuatFromHips.copy(head.quaternion)
  let current: Object3D | null = head.parent
  while (current && current !== hips) {
    q.premultiply(current.quaternion)
    current = current.parent
  }
  if (!current) return 0
  q.premultiply(hips.quaternion)

  const forward = _headForward.set(0, 0, 1).applyQuaternion(q)
  const up = _headUp.set(0, 1, 0).applyQuaternion(q)

  // 下向きが正（上向きは負なので進み具合は 0）
  const pitch = Math.asin(Math.min(1, Math.max(-1, -forward.y)))
  const progress = computeTorsoBendProgress(pitch, torsoBend)
  if (progress === 0) return 0

  const dirX = forward.x + up.x
  const dirZ = forward.z + up.z
  const length = Math.hypot(dirX, dirZ)
  if (length >= MIN_PULL_BACK_DIRECTION) outDirection.set(-dirX / length, 0, -dirZ / length)
  return progress
}

const _pullBack = new Vector3()

/**
 * updateHipsFromHeadTracking が膝を曲げた VRM。遊び以下に戻ったとき、ここに入っていれば 1 回だけ脚を 0 に戻す。
 * 止まっているときは脚のアニメーションが無く、最後に書いた膝の角度が残って、顔を上げても膝が曲がったままになるため
 */
const _kneeBentVrms = new WeakSet<VRM>()

/**
 * 頭の相対移動量からhips位置を更新し、しゃがみ時は膝曲げを適用
 * relativeHeadChange/initialHipsPosがnullまたはisRapidMovementの場合はスキップ
 *
 * 腰は「アバターの目がカメラの位置に来る」ところへ置く:
 * hips.position = initialHipsPos + relativeHeadChange − (e − e0)
 * （e: いまの姿勢で腰から見た目の位置、e0: 基本姿勢での同じ値）。
 * 首を軸に目が前へ出る分・背中を曲げて頭が前へ出る分・首を振って目が弧を描く分がまとめて打ち消され、
 * 下を向くと腰が後ろへ下がって、胴が目の真下から外れる（床が見える）。
 *
 * さらに下を向いたときだけ、背中の曲げと同じ進み具合 t で
 * - 体全体を水平に後ろ（頭が向いている方位の逆）へ t × torsoBend.pullBack 引く（既定は最大 12cm）。
 *   胸を視界の外へ出すため。一人称では頭を描かないので本人には分からないが、アバターの目はその分カメラより後ろへずれる
 * - 腰を t × torsoBend.kneeDrop 落として屈伸する（既定は最大 6cm）。その分アバターの目はカメラより低くなる
 * pullBack・kneeDrop を 0 にすると、それぞれしない（両方 0 で目がカメラに一致する）。head が無いアバターではどちらもしない。
 *
 * 膝は、腰が立ち姿勢から落ちた量（屈伸の分も含む）から computeKneeBendAngles の角度で曲げる（足が床に残る）。
 * 落ちた量が KNEE_BEND_DEADZONE 以下なら脚に触らない（脚のアニメーションを上書きしない）。
 * ただしこの関数が前に膝を曲げていた VRM では、遊び以下に戻った最初の 1 回だけ脚を 0（まっすぐ）に戻す
 *
 * 背中と頭の回転を読むので、**applyUpperBodyRotation の後に呼ぶこと**
 * @param torsoBend 体を後ろへ引く量（pullBack）・腰を落とす量（kneeDrop）と進み具合（startPitch・fullPitch）。
 *   省略すると DEFAULT_TORSO_BEND
 */
export function updateHipsFromHeadTracking(
  vrm: VRM,
  relativeHeadChange: Vector3 | null,
  initialHipsPos: Vector3 | null,
  isRapidMovement: boolean,
  legLength: number,
  torsoBend: TorsoBendConfig = DEFAULT_TORSO_BEND,
): void {
  if (!relativeHeadChange || !initialHipsPos || isRapidMovement) return

  const hips = vrm.humanoid?.getNormalizedBoneNode('hips')
  if (!hips) return

  // 目の位置が求められないアバター（head も無いなど）では補正しない（今までの動き）
  const hasEye = computeEyeOffsetsFromHips(vrm, hips, _eyePosed, _eyeRest)
  const eyeShift = hasEye ? _eyePosed.sub(_eyeRest) : _eyePosed.set(0, 0, 0)

  // 下を向いた進み具合と、体を引く向き（水平のみ）
  const pullBack = _pullBack
  const lookDown = computeLookDown(vrm, hips, torsoBend, pullBack)
  pullBack.multiplyScalar(lookDown * torsoBend.pullBack)

  // 背中を曲げた分で腰を立ち姿勢より上げると足が浮くので、上げるのは頭が実際に上がった分まで。
  // そのぶんアバターの頭がカメラより少し低くなるのは許す（カメラの位置が正）
  const maxY = Math.max(0, relativeHeadChange.y)
  const correctedY = Math.min(relativeHeadChange.y - eyeShift.y, maxY)

  // 下を向いた分だけ屈伸する。そのあと腰が床を突き抜けない範囲に丸める
  // （膝を曲げる量も、この合計の落ちた量から求める。下を向いて頭が数 cm 下がった分は上の補正で消えるので、
  // しゃがみとはみなさない）
  const headChangeY = clampHipsDropY(correctedY - lookDown * torsoBend.kneeDrop, legLength)
  hips.position.set(
    initialHipsPos.x + relativeHeadChange.x - eyeShift.x + pullBack.x,
    initialHipsPos.y + headChangeY,
    initialHipsPos.z + relativeHeadChange.z - eyeShift.z + pullBack.z,
  )

  const hipsDropAmount = -headChangeY
  if (hipsDropAmount <= KNEE_BEND_DEADZONE) {
    // 遊び以下なら脚に触らない（脚のアニメーションを上書きしない）。
    // ただし前のフレームまでこの関数で曲げていたなら、曲げが残らないよう 1 回だけ脚を 0 に戻す
    if (!_kneeBentVrms.has(vrm)) return
    applyKneeBend(vrm, 0, legLength)
    _kneeBentVrms.delete(vrm)
    return
  }
  applyKneeBend(vrm, hipsDropAmount, legLength)
  _kneeBentVrms.add(vrm)
}

/**
 * VRMの足の長さを計測する
 * 左足の upperLeg → lowerLeg → foot の距離を合計
 */
export function measureLegLength(vrm: VRM): number {
  const leftUpperLeg = vrm.humanoid?.getNormalizedBoneNode('leftUpperLeg')
  const leftLowerLeg = vrm.humanoid?.getNormalizedBoneNode('leftLowerLeg')
  const leftFoot = vrm.humanoid?.getNormalizedBoneNode('leftFoot')

  if (!leftUpperLeg || !leftLowerLeg || !leftFoot) {
    return DEFAULT_LEG_LENGTH
  }

  const upperLegPos = new Vector3()
  const lowerLegPos = new Vector3()
  const footPos = new Vector3()

  leftUpperLeg.getWorldPosition(upperLegPos)
  leftLowerLeg.getWorldPosition(lowerLegPos)
  leftFoot.getWorldPosition(footPos)

  const upperLegLength = upperLegPos.distanceTo(lowerLegPos)
  const lowerLegLength = lowerLegPos.distanceTo(footPos)

  return upperLegLength + lowerLegLength
}
