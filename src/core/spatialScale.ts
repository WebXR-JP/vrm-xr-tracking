import type { VRM } from '@pixiv/three-vrm'
import { Box3, Vector3 } from 'three'
import { getAvatarRestEyePosition } from './tracking.js'

/** 既定のユーザー身長（m）。 */
export const DEFAULT_USER_HEIGHT = 1.7

/** ユーザー身長の安全下限（m）。0 除算や極端な空間スケール破綻を防ぐ。 */
export const MIN_USER_HEIGHT = 0.5

/** ユーザー身長の安全上限（m）。 */
export const MAX_USER_HEIGHT = 2.5

/** 身長に対する標準的な目の高さの比率。 */
export const EYE_HEIGHT_RATIO = 0.94

/** 計測不能時に用いる既定のアバター身長（m）。 */
export const DEFAULT_AVATAR_HEIGHT = 1.6

const _eyePos = new Vector3()
const _bounds = new Box3()
const _worldScale = new Vector3()

/**
 * ユーザー身長を許容範囲（{@link MIN_USER_HEIGHT} 〜 {@link MAX_USER_HEIGHT}）に丸める。
 * `NaN` や無限大など有限数でない場合は {@link DEFAULT_USER_HEIGHT} を返す。
 *
 * @param height - ユーザー身長（m）。
 * @returns 安全な範囲にクランプされた身長（m）。
 */
export function clampUserHeight(height: number): number {
  if (!Number.isFinite(height)) return DEFAULT_USER_HEIGHT
  return Math.min(MAX_USER_HEIGHT, Math.max(MIN_USER_HEIGHT, height))
}

/**
 * アバターの基本姿勢（直立・足元 `y = 0`）における目の高さ（m）を計測する。
 *
 * @param vrm - 対象の VRM モデル。
 * @returns 基本姿勢での目線高さ（m）。目・頭ボーンが無く正の高さが得られない場合は `null`。
 */
export function measureAvatarEyeHeight(vrm: VRM): number | null {
  const pos = getAvatarRestEyePosition(vrm, _eyePos)
  if (!pos || !Number.isFinite(pos.y) || pos.y <= 0) return null
  return pos.y
}

/**
 * VRM アバターの身長（m）を計測する。
 *
 * @param vrm - 対象の VRM モデル。
 * @param fallbackHeight - ボーン・バウンディングボックスのいずれでも計測できない場合のフォールバック身長（m）。
 * @returns 推定されたアバター身長（m）。
 * @remarks
 * 基本姿勢の目線高さを {@link EYE_HEIGHT_RATIO} で割って算出する。
 * 目・頭ボーンが無いモデルのみ、`vrm.scene` のバウンディングボックス高さへフォールバックする。
 */
export function measureAvatarHeight(
  vrm: VRM,
  fallbackHeight: number = DEFAULT_AVATAR_HEIGHT,
): number {
  // ADR: 耳・帽子・アホ毛・装飾メッシュによる Box3 膨張を回避し、WebXR `local-floor`（フロア `y = 0`）へ
  // `avatarHeight / userHeight` の空間スケールを適用したときに直立 HMD 高さ（`userHeight * EYE_HEIGHT_RATIO`）が
  // アバターの目線高さ（`eyeHeight`）と一致するように、目線高さ基準（`eyeHeight / EYE_HEIGHT_RATIO`）を優先する。
  const eyeHeight = measureAvatarEyeHeight(vrm)
  if (eyeHeight !== null) {
    return eyeHeight / EYE_HEIGHT_RATIO
  }

  vrm.scene.updateMatrixWorld(true)
  _bounds.setFromObject(vrm.scene)
  vrm.scene.getWorldScale(_worldScale)
  const worldHeight = _bounds.max.y - _bounds.min.y
  const localHeight = _worldScale.y > 0 ? worldHeight / _worldScale.y : worldHeight
  if (Number.isFinite(localHeight) && localHeight > 0) {
    return localHeight
  }

  return Number.isFinite(fallbackHeight) && fallbackHeight > 0
    ? fallbackHeight
    : DEFAULT_AVATAR_HEIGHT
}

/**
 * ユーザー身長とアバター身長から WebXR トラッキング空間のスケール倍率を算出する。
 *
 * @param avatarHeight - アバター身長（m）。
 * @param userHeight - ユーザー身長（m）。範囲外の値は {@link clampUserHeight} で丸める。
 * @returns 空間スケール倍率（`avatarHeight / clampedUserHeight`）。`avatarHeight` が正の有限数でない場合は `1`。
 */
export function computeSpatialScale(avatarHeight: number, userHeight: number): number {
  if (!Number.isFinite(avatarHeight) || avatarHeight <= 0) return 1
  return avatarHeight / clampUserHeight(userHeight)
}

/** {@link createUserHeightStore} の設定 */
export interface UserHeightStoreOptions {
  /**
   * 初期のユーザー身長（m）。範囲外の値は {@link clampUserHeight} で丸める。
   *
   * @defaultValue `DEFAULT_USER_HEIGHT` (`1.7`)
   */
  readonly initialHeight?: number
}

/** ユーザー身長データを保持し、空間スケール算出と変更購読を提供するストア */
export interface UserHeightStore {
  /** 現在のユーザー身長（m）を取得する。 */
  getHeight(): number
  /**
   * ユーザー身長（m）を更新する。
   * 許容範囲外の値は {@link clampUserHeight} で丸められ、現在値から変化した場合のみ購読者へ通知する。
   *
   * @param height - 新しいユーザー身長（m）。
   */
  setHeight(height: number): void
  /** ユーザー身長を初期値へ戻す。現在値から変化した場合のみ購読者へ通知する。 */
  reset(): void
  /**
   * 指定したアバター身長（m）に対する空間スケール倍率を返す。
   *
   * @param avatarHeight - アバター身長（m）。
   * @returns 空間スケール倍率。
   */
  getSpatialScale(avatarHeight: number): number
  /**
   * 指定した VRM モデルのアバター身長を計測し、空間スケール倍率を返す。
   *
   * @param vrm - 対象の VRM モデル。
   * @returns 空間スケール倍率。
   */
  getSpatialScaleForVRM(vrm: VRM): number
  /**
   * ユーザー身長の変更を購読する（`useSyncExternalStore` 互換）。
   *
   * @param listener - 身長変更時に呼ばれるコールバック。
   * @returns 購読解除関数。
   */
  subscribe(listener: () => void): () => void
}

/**
 * ユーザー身長データと空間スケール算出を管理する {@link UserHeightStore} を生成する。
 *
 * @param options - 初期身長などの設定。
 * @returns 新しいユーザー身長ストア。
 */
export function createUserHeightStore(options?: UserHeightStoreOptions): UserHeightStore {
  const initialHeight = clampUserHeight(options?.initialHeight ?? DEFAULT_USER_HEIGHT)
  let currentHeight = initialHeight
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }

  const getHeight = (): number => currentHeight

  const setHeight = (height: number): void => {
    const next = clampUserHeight(height)
    if (next === currentHeight) return
    currentHeight = next
    notify()
  }

  const reset = (): void => {
    if (currentHeight === initialHeight) return
    currentHeight = initialHeight
    notify()
  }

  const getSpatialScale = (avatarHeight: number): number =>
    computeSpatialScale(avatarHeight, currentHeight)

  const getSpatialScaleForVRM = (vrm: VRM): number =>
    computeSpatialScale(measureAvatarHeight(vrm), currentHeight)

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  return {
    getHeight,
    setHeight,
    reset,
    getSpatialScale,
    getSpatialScaleForVRM,
    subscribe,
  }
}

/** パッケージ既定の共有ユーザー身長ストア */
export const defaultUserHeightStore: UserHeightStore = createUserHeightStore()
