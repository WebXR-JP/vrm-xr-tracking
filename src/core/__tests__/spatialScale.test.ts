import type { VRM, VRMHumanoid, VRMPose } from '@pixiv/three-vrm'
import { BoxGeometry, Mesh, MeshBasicMaterial, Object3D, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import {
  clampUserHeight,
  computeSpatialScale,
  createUserHeightStore,
  DEFAULT_AVATAR_HEIGHT,
  DEFAULT_USER_HEIGHT,
  EYE_HEIGHT_RATIO,
  MAX_USER_HEIGHT,
  MIN_USER_HEIGHT,
  measureAvatarEyeHeight,
  measureAvatarHeight,
} from '../spatialScale.js'
import { computeHeadOffsetFromRestPose, getAvatarRestHipsPosition } from '../tracking.js'

/** 実際のボーン階層を持つ VRM モックを構築する */
function createAvatarVRM(options: {
  eyeHeight?: number
  useEyes?: boolean
  headHeight?: number
  meshHeight?: number
}): VRM {
  const scene = new Object3D()
  const bones: Record<string, Object3D> = {}

  if (options.eyeHeight !== undefined || options.headHeight !== undefined) {
    const hips = new Object3D()
    const hipsY = (options.eyeHeight ?? options.headHeight ?? 1.5) * 0.55
    hips.position.set(0, hipsY, 0)
    const head = new Object3D()
    const headY =
      options.headHeight !== undefined
        ? options.headHeight - hipsY
        : (options.eyeHeight ?? 1.5) - hipsY - 0.08
    head.position.set(0, headY, 0)
    scene.add(hips)
    hips.add(head)
    bones.hips = hips
    bones.head = head

    if (options.useEyes !== false && options.eyeHeight !== undefined) {
      const eyeOffsetY = options.eyeHeight - hipsY - headY
      const leftEye = new Object3D()
      leftEye.position.set(0.03, eyeOffsetY, 0.08)
      const rightEye = new Object3D()
      rightEye.position.set(-0.03, eyeOffsetY, 0.08)
      head.add(leftEye)
      head.add(rightEye)
      bones.leftEye = leftEye
      bones.rightEye = rightEye
    }

    const normalizedRestPose: VRMPose = { hips: { position: [0, hipsY, 0] } }
    scene.updateMatrixWorld(true)

    // ADR: テスト用 VRM モックとして最小限の humanoid プロパティのみ実装して型変換する
    const humanoid = {
      getNormalizedBoneNode: (name: string) => bones[name] ?? null,
      normalizedRestPose,
    } as unknown as VRMHumanoid
    return { scene, humanoid } as unknown as VRM
  }

  if (options.meshHeight !== undefined) {
    const mesh = new Mesh(new BoxGeometry(0.5, options.meshHeight, 0.3), new MeshBasicMaterial())
    mesh.position.set(0, options.meshHeight / 2, 0)
    scene.add(mesh)
  }

  scene.updateMatrixWorld(true)
  // ADR: ボーンを持たない VRM モックとして最小限の humanoid のみを定義する
  const humanoid = {
    getNormalizedBoneNode: () => null,
  } as unknown as VRMHumanoid
  return { scene, humanoid } as unknown as VRM
}

describe('spatialScale', () => {
  describe('clampUserHeight', () => {
    it('許容範囲内の身長はそのまま返す', () => {
      expect(clampUserHeight(1.65)).toBeCloseTo(1.65)
      expect(clampUserHeight(MIN_USER_HEIGHT)).toBe(MIN_USER_HEIGHT)
      expect(clampUserHeight(MAX_USER_HEIGHT)).toBe(MAX_USER_HEIGHT)
    })

    it('下限未満・上限超過をクランプする', () => {
      expect(clampUserHeight(0.1)).toBe(MIN_USER_HEIGHT)
      expect(clampUserHeight(-1)).toBe(MIN_USER_HEIGHT)
      expect(clampUserHeight(4.0)).toBe(MAX_USER_HEIGHT)
    })

    it('NaN や無限大は DEFAULT_USER_HEIGHT を返す', () => {
      expect(clampUserHeight(Number.NaN)).toBe(DEFAULT_USER_HEIGHT)
      expect(clampUserHeight(Number.POSITIVE_INFINITY)).toBe(DEFAULT_USER_HEIGHT)
      expect(clampUserHeight(Number.NEGATIVE_INFINITY)).toBe(DEFAULT_USER_HEIGHT)
    })
  })

  describe('measureAvatarEyeHeight / measureAvatarHeight', () => {
    it('leftEye/rightEye がある VRM は目線高さ / EYE_HEIGHT_RATIO をアバター身長として返す', () => {
      const eyeHeight = 1.41
      const vrm = createAvatarVRM({ eyeHeight, useEyes: true })

      expect(measureAvatarEyeHeight(vrm)).toBeCloseTo(eyeHeight)
      expect(measureAvatarHeight(vrm)).toBeCloseTo(eyeHeight / EYE_HEIGHT_RATIO)
    })

    it('目ボーンが無く head ボーンのみの VRM は head + HEAD_TO_EYE_OFFSET から身長を算出する', () => {
      const vrm = createAvatarVRM({ headHeight: 1.35, useEyes: false })
      const eyeHeight = measureAvatarEyeHeight(vrm)

      expect(eyeHeight).toBeCloseTo(1.5)
      expect(measureAvatarHeight(vrm)).toBeCloseTo(1.5 / EYE_HEIGHT_RATIO)
    })

    it('しゃがみ・前傾や vrm.scene のスケール・回転に左右されず基本姿勢の身長を返す', () => {
      const vrm = createAvatarVRM({ eyeHeight: 1.504, useEyes: true })
      const hips = vrm.humanoid.getNormalizedBoneNode('hips')!
      const head = vrm.humanoid.getNormalizedBoneNode('head')!
      hips.position.y -= 0.35
      head.rotation.x = 0.6
      vrm.scene.rotation.y = Math.PI
      vrm.scene.position.set(2, 0, -3)
      vrm.scene.scale.setScalar(1.5)
      vrm.scene.updateMatrixWorld(true)

      expect(measureAvatarEyeHeight(vrm)).toBeCloseTo(1.504)
      expect(measureAvatarHeight(vrm)).toBeCloseTo(1.504 / EYE_HEIGHT_RATIO)
    })

    it('ボーンが無い場合はシーンのバウンディングボックス高さへフォールバックする', () => {
      const vrm = createAvatarVRM({ meshHeight: 1.3 })
      vrm.scene.scale.setScalar(2)
      vrm.scene.updateMatrixWorld(true)

      expect(measureAvatarEyeHeight(vrm)).toBeNull()
      expect(measureAvatarHeight(vrm)).toBeCloseTo(1.3)
    })

    it('ボーンもメッシュも無い空シーンは fallbackHeight / DEFAULT_AVATAR_HEIGHT を返す', () => {
      const vrm = createAvatarVRM({})

      expect(measureAvatarEyeHeight(vrm)).toBeNull()
      expect(measureAvatarHeight(vrm)).toBe(DEFAULT_AVATAR_HEIGHT)
      expect(measureAvatarHeight(vrm, 1.45)).toBe(1.45)
    })
  })

  describe('computeSpatialScale', () => {
    it('アバター身長とユーザー身長の比率を返す', () => {
      expect(computeSpatialScale(1.7, 1.7)).toBeCloseTo(1)
      expect(computeSpatialScale(1.2, 1.6)).toBeCloseTo(0.75)
      expect(computeSpatialScale(2.0, 1.6)).toBeCloseTo(1.25)
    })

    it('ユーザー身長はクランプされ、無効なアバター身長では 1 を返す', () => {
      expect(computeSpatialScale(1.5, 0.1)).toBeCloseTo(1.5 / MIN_USER_HEIGHT)
      expect(computeSpatialScale(0, 1.7)).toBe(1)
      expect(computeSpatialScale(-1, 1.7)).toBe(1)
      expect(computeSpatialScale(Number.NaN, 1.7)).toBe(1)
    })
  })

  describe('createUserHeightStore', () => {
    it('初期値の取得・クランプ・変更通知・重複抑止・リセットが正しく動作する', () => {
      const defaultStore = createUserHeightStore()
      expect(defaultStore.getHeight()).toBe(DEFAULT_USER_HEIGHT)

      const store = createUserHeightStore({ initialHeight: 1.65 })
      expect(store.getHeight()).toBeCloseTo(1.65)

      const listener = vi.fn()
      const unsubscribe = store.subscribe(listener)

      store.setHeight(1.8)
      expect(store.getHeight()).toBeCloseTo(1.8)
      expect(listener).toHaveBeenCalledTimes(1)

      // 同じ値を設定しても通知しない
      store.setHeight(1.8)
      expect(listener).toHaveBeenCalledTimes(1)

      // 範囲外はクランプされる
      store.setHeight(5.0)
      expect(store.getHeight()).toBe(MAX_USER_HEIGHT)
      expect(listener).toHaveBeenCalledTimes(2)

      store.reset()
      expect(store.getHeight()).toBeCloseTo(1.65)
      expect(listener).toHaveBeenCalledTimes(3)

      // 初期値のまま reset しても通知しない
      store.reset()
      expect(listener).toHaveBeenCalledTimes(3)

      unsubscribe()
      store.setHeight(1.75)
      expect(listener).toHaveBeenCalledTimes(3)
    })

    it('getSpatialScale / getSpatialScaleForVRM で空間スケールを自動算出できる', () => {
      const store = createUserHeightStore({ initialHeight: 1.6 })
      expect(store.getSpatialScale(1.2)).toBeCloseTo(0.75)

      const smallAvatarEyeHeight = 1.2 * EYE_HEIGHT_RATIO
      const vrm = createAvatarVRM({ eyeHeight: smallAvatarEyeHeight, useEyes: true })
      expect(store.getSpatialScaleForVRM(vrm)).toBeCloseTo(0.75)
    })
  })

  describe('フロア基準での空間スケールと頭追従の統合検証', () => {
    it('ユーザー身長とアバター身長から決まる空間スケールを WebXR フロア座標へ掛けると、キャリブレーションなしで直立時の頭変位が 0・しゃがみ変位が scale 倍になる', () => {
      const userHeight = 1.8
      const avatarEyeHeight = 1.2 * EYE_HEIGHT_RATIO
      const vrm = createAvatarVRM({ eyeHeight: avatarEyeHeight, useEyes: true })
      // VRM 1.0 を -Z 向きに配置
      vrm.scene.rotation.y = Math.PI
      vrm.scene.updateMatrixWorld(true)

      const store = createUserHeightStore({ initialHeight: userHeight })
      const spatialScale = store.getSpatialScaleForVRM(vrm)
      expect(spatialScale).toBeCloseTo(1.2 / 1.8)

      // WebXR local-floor 原点 (y = 0) に立つユーザーの HMD ローカル高さ
      const standingHmdLocalY = userHeight * EYE_HEIGHT_RATIO
      const standingCameraWorld = new Vector3(
        0,
        standingHmdLocalY * spatialScale,
        0.08 * spatialScale,
      )
      // Z 方向は目ボーンの前方オフセット分だけずれるが、高さ Y のズレは 0 になる
      const standingOffset = computeHeadOffsetFromRestPose(vrm, standingCameraWorld)
      expect(standingOffset).not.toBeNull()
      expect(standingOffset!.y).toBeCloseTo(0)

      // ユーザーが現実で 0.30m しゃがむと、空間スケール後のカメラは 0.30 * spatialScale 下がる
      const crouchDeltaUser = 0.3
      const crouchedCameraWorld = new Vector3(
        0,
        (standingHmdLocalY - crouchDeltaUser) * spatialScale,
        0,
      )
      const crouchedOffset = computeHeadOffsetFromRestPose(vrm, crouchedCameraWorld)
      expect(crouchedOffset).not.toBeNull()
      expect(crouchedOffset!.y).toBeCloseTo(-crouchDeltaUser * spatialScale)

      // 基本姿勢の hips 位置が取得できることも併せて確認
      expect(getAvatarRestHipsPosition(vrm)?.y).toBeGreaterThan(0)
    })
  })
})
