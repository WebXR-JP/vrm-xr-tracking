import type { VRM } from '@pixiv/three-vrm'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  computeSpatialScale,
  defaultUserHeightStore,
  measureAvatarHeight,
  type UserHeightStore,
} from '../core/spatialScale.js'

/** {@link useUserHeight} の戻り値 */
export interface UserHeightState {
  /** 現在のユーザー身長（m）。 */
  readonly userHeight: number
  /** ユーザー身長（m）を更新する。許容範囲外の値はストア側でクランプされる。 */
  readonly setUserHeight: (height: number) => void
  /** ユーザー身長を初期値へ戻す。 */
  readonly resetUserHeight: () => void
}

/** {@link useSpatialScale} の設定 */
export interface UseSpatialScaleOptions {
  /**
   * 参照するユーザー身長ストア。
   *
   * @defaultValue `defaultUserHeightStore`
   */
  readonly store?: UserHeightStore
  /**
   * アバター身長（m）を明示指定する。
   * 正の有限数を渡した場合は自動計測を省略してこの値を用い、省略または無効な値の場合は VRM から自動計測する。
   */
  readonly avatarHeight?: number
}

/** {@link useSpatialScale} の戻り値 */
export interface SpatialScaleState {
  /** 現在のユーザー身長（m）。 */
  readonly userHeight: number
  /** 計測または指定されたアバター身長（m）。VRM が未指定の場合は `null`。 */
  readonly avatarHeight: number | null
  /** ユーザー身長とアバター身長から自動決定された空間スケール倍率。VRM が未指定の場合は `1`。 */
  readonly scale: number
}

/**
 * ユーザー身長ストアを購読し、現在値と更新関数を返す React フック。
 *
 * @param store - 購読対象のストア。省略時は {@link defaultUserHeightStore}。
 * @returns ユーザー身長と更新・リセット関数。
 */
export function useUserHeight(store: UserHeightStore = defaultUserHeightStore): UserHeightState {
  const userHeight = useSyncExternalStore(store.subscribe, store.getHeight, store.getHeight)
  const setUserHeight = useCallback(
    (height: number) => {
      store.setHeight(height)
    },
    [store],
  )
  const resetUserHeight = useCallback(() => {
    store.reset()
  }, [store])

  return useMemo(
    () => ({ userHeight, setUserHeight, resetUserHeight }),
    [userHeight, setUserHeight, resetUserHeight],
  )
}

/**
 * ユーザー身長と VRM アバター身長から WebXR 空間スケールを自動決定する React フック。
 *
 * @param vrm - 対象の VRM モデル。未読み込み時は `null` または `undefined`。
 * @param options - 使用するストアや明示的なアバター身長などの設定。
 * @returns ユーザー身長・アバター身長・空間スケールを含む状態オブジェクト。
 */
export function useSpatialScale(
  vrm: VRM | null | undefined,
  options?: UseSpatialScaleOptions,
): SpatialScaleState {
  const store = options?.store ?? defaultUserHeightStore
  const userHeight = useSyncExternalStore(store.subscribe, store.getHeight, store.getHeight)

  const explicitAvatarHeight =
    typeof options?.avatarHeight === 'number' &&
    Number.isFinite(options.avatarHeight) &&
    options.avatarHeight > 0
      ? options.avatarHeight
      : null

  const measuredAvatarHeight = useMemo(
    () => (explicitAvatarHeight === null && vrm ? measureAvatarHeight(vrm) : null),
    [explicitAvatarHeight, vrm],
  )

  const avatarHeight = explicitAvatarHeight ?? measuredAvatarHeight
  const scale = avatarHeight === null ? 1 : computeSpatialScale(avatarHeight, userHeight)

  return useMemo(() => ({ userHeight, avatarHeight, scale }), [userHeight, avatarHeight, scale])
}
