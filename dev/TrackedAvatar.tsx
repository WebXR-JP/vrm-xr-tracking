import type { VRM } from '@pixiv/three-vrm'
import { type RefObject, useRef, useState } from 'react'
import { Object3D, Quaternion, Vector3 } from 'three'
import {
  applyArmIK,
  applyFullBodyTracking,
  applyHandRotation,
  applyUpperBodyRotation,
  computeHeadOffsetFromRestPose,
  createTrackerSource,
  extractHeadRotationFromCamera,
  getAvatarRestHipsPosition,
  hasFullBodyTrackers,
  measureLegLength,
  resetBodyYaw,
  type TorsoBendConfig,
  type TrackerPose,
  type TrackerRole,
  updateBodyYaw,
  updateHipsFromHeadTracking,
  wrapAngle,
  xrLocalToWorldPosition,
} from '../src'
import {
  useFingerCurl,
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
} from '../src/react'
import { type BodyMetrics, bodyMetricsKey, measureBodyMetrics } from './bodyMetrics'
import { getXRManager, useFrame } from './r3f'
import { type SimFrame, syncSimFrameToTrackerSource } from './simulation'

type Props = {
  vrm: VRM
  /** コントローラーの握りの中心から手首へ戻すオフセット（m、0 で無効） */
  gripToWristOffset: number
  /** VR に入らずに動かすとき（見本のポーズ・ログの再生）の手と頭。null なら XR の入力を使う */
  simRef: RefObject<SimFrame | null>
  /** 一人称で見ている（VR と同じく頭を隠す） */
  firstPerson: boolean
  /** 下を向いたときに背中を曲げる量（確認ページのスライダーの値。見本のポーズでも XR の入力でも使う） */
  torsoBend: TorsoBendConfig
  /** ユーザー身長とアバター身長から自動決定された空間スケール */
  spatialScale: number
  /** 見本のポーズのときの腰の動き。値が変わったときだけ呼ぶ（XR の入力のときは null） */
  onBodyMetrics: (metrics: BodyMetrics | null) => void
}

/** 基本姿勢で控えておく値（VRM を読んだ直後に 1 回だけ） */
interface RestPose {
  vrm: VRM
  initialHipsPos: Vector3
  legLength: number
}

const METRICS_INTERVAL = 0.25

const _sceneWorldQuat = new Quaternion()
const _bodyWorldQuat = new Quaternion()
const _cameraWorldPos = new Vector3()
const _cameraWorldQuat = new Quaternion()
const _leftHandWorld = new Vector3()
const _rightHandWorld = new Vector3()
const _scaledEyeWorldPos = new Vector3()
const _relativeHeadChange = new Vector3()
const EMPTY_TRACKERS: Partial<Record<TrackerRole, TrackerPose>> = {}

/**
 * HMD とコントローラー（またはシミュレーション）でアバターを動かす（WebXR 参照空間のフロア基準・等倍アバター）。
 * 空間スケールは XROrigin 側のトラッキング空間へ適用し、アバター自体はキャリブレーションなしでフロアに立てる
 */
export function TrackedAvatar({
  vrm,
  gripToWristOffset,
  simRef,
  firstPerson,
  torsoBend,
  spatialScale,
  onBodyMetrics,
}: Props) {
  const restPoseRef = useRef<RestPose | null>(null)
  const metricsElapsedRef = useRef(0)
  const lastMetricsRef = useRef('')

  const webxrSource = useWebXRTrackingSource({ gripToWristOffset })
  const webxrBodySource = useWebXRBodyTrackingSource()
  const [simSource] = useState(() => createTrackerSource({ id: 'simulation' }))

  // useTrackingInput が同フレーム内で最新のシミュレーション値を読めるよう、input フェーズで先に同期する
  useFrame(
    (state) => {
      const isPresenting = Boolean(getXRManager(state)?.isPresenting)
      syncSimFrameToTrackerSource(simSource, isPresenting ? null : simRef.current)
    },
    { phase: 'input' },
  )

  const frameRef = useTrackingInput([webxrSource, webxrBodySource, simSource])
  const { updateFingerCurl } = useFingerCurl({ vrm })

  useFrame((state, delta) => {
    const xr = getXRManager(state)
    const isPresenting = Boolean(xr?.isPresenting)

    if (restPoseRef.current?.vrm !== vrm) {
      vrm.scene.updateMatrixWorld(true)
      restPoseRef.current = {
        vrm,
        initialHipsPos: getAvatarRestHipsPosition(vrm) ?? new Vector3(),
        legLength: measureLegLength(vrm),
      }
    }
    const restPose = restPoseRef.current

    // 一人称で頭の中が映らないよう、VR の間（と確認ページの「目から」）は頭（髪ごと）を縮めて隠す
    vrm.humanoid.getRawBoneNode('head')?.scale.setScalar(isPresenting || firstPerson ? 0 : 1)

    const sim = isPresenting ? null : simRef.current
    const frame = frameRef.current
    const trackers = frame?.trackers ?? EMPTY_TRACKERS
    const trackingSpace = { scale: spatialScale }

    if (sim) {
      // シミュレーション時は腰 yaw の記憶を消して -Z 正面を向かせる
      resetBodyYaw(vrm)
      vrm.scene.updateMatrixWorld(true)

      applyUpperBodyRotation(vrm, 0, sim.headPitch, 0, torsoBend)
      _scaledEyeWorldPos.copy(sim.headPosition).add(sim.headChange).multiplyScalar(spatialScale)
      const headOffset = computeHeadOffsetFromRestPose(vrm, _scaledEyeWorldPos, _relativeHeadChange)
      updateHipsFromHeadTracking(
        vrm,
        headOffset,
        restPose.initialHipsPos,
        false,
        restPose.legLength,
        torsoBend,
      )

      vrm.scene.updateWorldMatrix(true, true)
      vrm.scene.getWorldQuaternion(_sceneWorldQuat)
      applyArmIK(vrm, trackers, _sceneWorldQuat, trackingSpace)
      applyHandRotation(vrm, trackers)
      updateFingerCurl(frame?.fingers, delta)
    } else if (isPresenting && xr) {
      if (hasFullBodyTrackers(trackers)) {
        applyFullBodyTracking(vrm, trackers, {
          space: trackingSpace,
          delta,
          initialHipsPos: restPose.initialHipsPos,
          legLength: restPose.legLength,
          torsoBend,
        })
        updateFingerCurl(frame?.fingers, delta)
      } else {
        const xrCamera = xr.getCamera()
        if (xrCamera instanceof Object3D) {
          xrCamera.getWorldPosition(_cameraWorldPos)
          xrCamera.getWorldQuaternion(_cameraWorldQuat)
        } else {
          xrLocalToWorldPosition(xrCamera.position, trackingSpace, _cameraWorldPos)
          _cameraWorldQuat.copy(xrCamera.quaternion)
        }

        vrm.scene.updateMatrixWorld(true)
        const head = extractHeadRotationFromCamera(vrm, _cameraWorldQuat)
        const leftHandWorld = trackers.leftHand?.position
          ? xrLocalToWorldPosition(trackers.leftHand.position, trackingSpace, _leftHandWorld)
          : null
        const rightHandWorld = trackers.rightHand?.position
          ? xrLocalToWorldPosition(trackers.rightHand.position, trackingSpace, _rightHandWorld)
          : null
        const bodyYaw = updateBodyYaw(vrm, head.yaw, leftHandWorld, rightHandWorld, delta)
        applyUpperBodyRotation(vrm, wrapAngle(head.yaw - bodyYaw), head.pitch, head.roll, torsoBend)

        const headOffset = computeHeadOffsetFromRestPose(vrm, _cameraWorldPos, _relativeHeadChange)
        updateHipsFromHeadTracking(
          vrm,
          headOffset,
          restPose.initialHipsPos,
          false,
          restPose.legLength,
          torsoBend,
        )

        vrm.scene.updateWorldMatrix(true, true)
        const hips = vrm.humanoid.getNormalizedBoneNode('hips')
        if (hips) hips.getWorldQuaternion(_bodyWorldQuat)
        else vrm.scene.getWorldQuaternion(_bodyWorldQuat)
        applyArmIK(vrm, trackers, _bodyWorldQuat, trackingSpace)
        applyHandRotation(vrm, trackers)
        updateFingerCurl(frame?.fingers, delta)
      }
    }

    vrm.update(delta)

    // 毎フレーム setState しないよう、間を空けて値が変わったときだけ知らせる（HandGizmos と同じ）
    metricsElapsedRef.current += delta
    if (metricsElapsedRef.current < METRICS_INTERVAL) return
    metricsElapsedRef.current = 0
    const metrics = sim
      ? measureBodyMetrics(vrm, restPose.initialHipsPos, 1, _scaledEyeWorldPos)
      : null
    const key = bodyMetricsKey(metrics)
    if (key === lastMetricsRef.current) return
    lastMetricsRef.current = key
    onBodyMetrics(metrics)
  })

  return <primitive object={vrm.scene} rotation={[0, Math.PI, 0]} />
}
