// @vitest-environment jsdom

import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Object3D, Quaternion, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  type CalibratedTrackingSource,
  createTrackerCalibrationStore,
  type TrackerCalibrationStore,
} from '../../core/trackerCalibration.js'
import { createTrackerSource } from '../../core/trackerSource.js'
import type { Pose6DoF, TrackerPose, TrackerRole } from '../../core/types.js'
import {
  type TrackerCalibrationState,
  useCalibratedTrackingSource,
  useTrackerCalibration,
} from '../useTrackerCalibration.js'

function createMockFbtVRM(hipsY = 0.9): VRM {
  const scene = new Object3D()
  const hips = new Object3D()
  hips.position.set(0, hipsY, 0)
  const head = new Object3D()
  head.position.set(0, 0.55, 0)
  const leftEye = new Object3D()
  leftEye.position.set(0.03, 0.06, 0.08)
  const rightEye = new Object3D()
  rightEye.position.set(-0.03, 0.06, 0.08)
  const leftFoot = new Object3D()
  leftFoot.position.set(0.1, -(hipsY - 0.05), 0)
  const rightFoot = new Object3D()
  rightFoot.position.set(-0.1, -(hipsY - 0.05), 0)

  scene.add(hips)
  hips.add(head)
  head.add(leftEye)
  head.add(rightEye)
  hips.add(leftFoot)
  hips.add(rightFoot)
  scene.updateMatrixWorld(true)

  const bones: Record<string, Object3D> = {
    hips,
    head,
    leftEye,
    rightEye,
    leftFoot,
    rightFoot,
  }
  const normalizedRestPose: VRMPose = { hips: { position: [0, hipsY, 0] } }
  // ADR: テスト用 VRM モックとして最小限の humanoid プロパティのみ実装して型変換する
  const humanoid = {
    getNormalizedBoneNode: (name: string) => bones[name] ?? null,
    normalizedRestPose,
  } as unknown as VRMHumanoid

  return { scene, humanoid } as unknown as VRM
}

function create6PointSample(): Partial<Record<TrackerRole, TrackerPose>> {
  const pose = (x: number, y: number, z: number): Pose6DoF => ({
    position: new Vector3(x, y, z),
    rotation: new Quaternion(),
  })
  return {
    head: pose(0, 1.51, -0.08),
    leftHand: pose(-0.5, 1.3, 0),
    rightHand: pose(0.5, 1.3, 0),
    hips: pose(0, 0.9, -0.15),
    leftFoot: pose(-0.1, 0.05, 0),
    rightFoot: pose(0.1, 0.05, 0),
  }
}

describe('useTrackerCalibration / useCalibratedTrackingSource', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // ADR: React 19 の act() 警告を抑制するため、jsdom テスト環境フラグを明示設定する
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('ストア経由でキャリブレーション状態・クリアが複数コンポーネント間で同期する', () => {
    const store: TrackerCalibrationStore = createTrackerCalibrationStore()
    const vrm = createMockFbtVRM()
    const sixPoints = create6PointSample()
    let stateA: TrackerCalibrationState | null = null
    let stateB: TrackerCalibrationState | null = null

    function ConsumerA() {
      stateA = useTrackerCalibration(vrm, { store })
      return null
    }

    function ConsumerB() {
      stateB = useTrackerCalibration(vrm, { store })
      return null
    }

    act(() => {
      root.render(createElement('div', null, createElement(ConsumerA), createElement(ConsumerB)))
    })

    expect(stateA!.status).toBe('uncalibrated')
    expect(stateA!.isCalibrated).toBe(false)
    expect(stateA!.canCalibrate(sixPoints)).toBe(true)

    // 3 点では失敗して状態は変わらない
    expect(
      stateA!.canCalibrate({
        head: sixPoints.head,
        leftHand: sixPoints.leftHand,
        rightHand: sixPoints.rightHand,
      }),
    ).toBe(false)
    act(() => {
      expect(
        stateA!.calibrate({
          head: sixPoints.head,
          leftHand: sixPoints.leftHand,
          rightHand: sixPoints.rightHand,
        }),
      ).toBeNull()
    })
    expect(stateB!.isCalibrated).toBe(false)

    // 6 点以上で成功し ConsumerB にも同期する
    act(() => {
      const result = stateA!.calibrate(sixPoints)
      expect(result).not.toBeNull()
    })

    expect(stateA!.status).toBe('calibrated')
    expect(stateA!.isCalibrated).toBe(true)
    expect(stateB!.status).toBe('calibrated')
    expect(stateB!.calibration).toBe(stateA!.calibration)

    act(() => {
      stateB!.clear()
    })

    expect(stateA!.isCalibrated).toBe(false)
    expect(stateB!.status).toBe('uncalibrated')
  })

  it('VRM 切り替え時は既定でキャリブレーションをリセットし、resetOnVrmChange: false では維持する', () => {
    const store = createTrackerCalibrationStore()
    const vrm1 = createMockFbtVRM(0.9)
    const vrm2 = createMockFbtVRM(0.8)
    const sixPoints = create6PointSample()

    // 初回マウント時に既存のキャリブレーションを消さないことも確認する
    store.calibrate(vrm1, sixPoints)
    let latest: TrackerCalibrationState | null = null

    function TestReset({ vrm }: { vrm: VRM | null }) {
      latest = useTrackerCalibration(vrm, { store })
      return null
    }

    act(() => {
      root.render(createElement(TestReset, { vrm: vrm1 }))
    })
    expect(latest!.isCalibrated).toBe(true)

    // 別 VRM へ差し替えると自動リセットされる
    act(() => {
      root.render(createElement(TestReset, { vrm: vrm2 }))
    })
    expect(latest!.isCalibrated).toBe(false)

    // resetOnVrmChange: false では維持される
    function TestKeep({ vrm }: { vrm: VRM | null }) {
      latest = useTrackerCalibration(vrm, { store, resetOnVrmChange: false })
      return null
    }

    act(() => {
      root.render(createElement(TestKeep, { vrm: vrm1 }))
    })
    act(() => {
      latest!.calibrate(sixPoints)
    })
    expect(latest!.isCalibrated).toBe(true)

    act(() => {
      root.render(createElement(TestKeep, { vrm: vrm2 }))
    })
    expect(latest!.isCalibrated).toBe(true)
  })

  it('useCalibratedTrackingSource は固定参照を保ちつつ入力ソース差し替えとストア更新に追従する', () => {
    const store = createTrackerCalibrationStore()
    const vrm = createMockFbtVRM(0.9)
    const sourceA = createTrackerSource({ id: 'sourceA' })
    const sourceB = createTrackerSource({ id: 'sourceB' })
    const sixPoints = create6PointSample()

    for (const [role, pose] of Object.entries(sixPoints)) {
      if (pose) {
        sourceA.setTracker(role as TrackerRole, pose.position, pose.rotation)
        sourceB.setTracker(
          role as TrackerRole,
          pose.position!.clone().add(new Vector3(0, 0, -0.05)),
          pose.rotation,
        )
      }
    }

    let calibratedRef: CalibratedTrackingSource | null = null
    let calibState: TrackerCalibrationState | null = null

    function Harness({ source }: { source: ReturnType<typeof createTrackerSource> }) {
      calibState = useTrackerCalibration(vrm, { store })
      calibratedRef = useCalibratedTrackingSource(source, store)
      return null
    }

    act(() => {
      root.render(createElement(Harness, { source: sourceA }))
    })
    const firstInstance = calibratedRef!

    // 初期状態（未キャリブレーション）は sourceA の生値をそのまま返す
    expect(firstInstance.sample(0.016)?.trackers.hips?.position?.z).toBeCloseTo(-0.15)

    // 再キャリブレーションしても getRawFrame() で二重補正されない
    act(() => {
      calibState!.calibrate(firstInstance.getRawFrame()!.trackers)
    })
    expect(firstInstance.sample(0.016)?.trackers.hips?.position?.z).toBeCloseTo(0, 5)

    // 入力ソースを sourceB へ差し替えてもラッパーのオブジェクト参照は変わらず、新しいソースを読む
    act(() => {
      root.render(createElement(Harness, { source: sourceB }))
    })
    expect(calibratedRef).toBe(firstInstance)
    expect(firstInstance.sample(0.016)?.trackers.hips?.position?.z).toBeCloseTo(-0.05, 5)
  })
})
