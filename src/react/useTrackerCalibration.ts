import type { VRM } from '@pixiv/three-vrm'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  type CalibratedTrackingSource,
  canCalibrateTrackers,
  createCalibratedTrackingSource,
  defaultTrackerCalibrationStore,
  type TrackerCalibrationData,
  type TrackerCalibrationStatus,
  type TrackerCalibrationStore,
} from '../core/trackerCalibration.js'
import type { TrackerPose, TrackerRole, TrackingInputSource } from '../core/types.js'

/** {@link useTrackerCalibration} の設定 */
export interface UseTrackerCalibrationOptions {
  /**
   * 参照するキャリブレーションストア。
   *
   * @defaultValue `defaultTrackerCalibrationStore`
   */
  readonly store?: TrackerCalibrationStore
  /**
   * トラッキング空間のスケール倍率（`avatarHeight / userHeight`）。
   *
   * @defaultValue `1`
   */
  readonly spatialScale?: number
  /**
   * キャリブレーションを許可する最小トラッカー数。
   *
   * @defaultValue `MIN_CALIBRATION_TRACKER_COUNT` (`6`)
   */
  readonly minTrackers?: number
  /**
   * キャリブレーション対象に含める部位ロール。
   *
   * @defaultValue `DEFAULT_CALIBRATION_ROLES`
   */
  readonly roles?: readonly TrackerRole[]
  /**
   * VRM モデルが別のモデルへ切り替わったときにキャリブレーションを自動でクリアするか。
   *
   * @defaultValue `true`
   */
  readonly resetOnVrmChange?: boolean
}

/** {@link useTrackerCalibration} の戻り値 */
export interface TrackerCalibrationState {
  /** 現在のキャリブレーションデータ。未キャリブレーション時は `null`。 */
  readonly calibration: TrackerCalibrationData | null
  /** 現在のキャリブレーション状態（`'uncalibrated'` または `'calibrated'`）。 */
  readonly status: TrackerCalibrationStatus
  /** キャリブレーション済みかどうか。 */
  readonly isCalibrated: boolean
  /**
   * 現在の VRM とトラッカー姿勢から 6 点以上のトラッカーをキャリブレーションし、ストアへ保存する。
   * VRM が未読み込みまたはトラッカー数不足などの場合は `null` を返し、既存状態は変更しない。
   */
  readonly calibrate: (
    trackers: Partial<Record<TrackerRole, TrackerPose>>,
  ) => TrackerCalibrationData | null
  /** 渡されたトラッカー姿勢マップでキャリブレーションを実行可能か判定する。 */
  readonly canCalibrate: (trackers: Partial<Record<TrackerRole, TrackerPose>>) => boolean
  /** ストアのキャリブレーションデータをクリアする。 */
  readonly clear: () => void
  /** 使用しているキャリブレーションストア。 */
  readonly store: TrackerCalibrationStore
}

/**
 * 6 点以上トラッキング時のトラッカーキャリブレーション状態を購読・操作する React フック。
 *
 * @param vrm - 対象の VRM 1.0 モデル。未読み込み時は `null` または `undefined`。
 * @param options - 使用するストア、空間スケール、最小トラッカー数、VRM 変更時リセットなどの設定。
 * @returns キャリブレーション状態と `calibrate` / `canCalibrate` / `clear` 操作関数。
 */
export function useTrackerCalibration(
  vrm: VRM | null | undefined,
  options?: UseTrackerCalibrationOptions,
): TrackerCalibrationState {
  const store = options?.store ?? defaultTrackerCalibrationStore
  const spatialScale = options?.spatialScale
  const minTrackers = options?.minTrackers
  const roles = options?.roles
  const resetOnVrmChange = options?.resetOnVrmChange ?? true

  const calibration = useSyncExternalStore(
    store.subscribe,
    store.getCalibration,
    store.getCalibration,
  )

  const prevVrmRef = useRef<VRM | null | undefined>(undefined)
  useEffect(() => {
    const currentVrm = vrm ?? null
    const prevVrm = prevVrmRef.current
    prevVrmRef.current = currentVrm
    if (resetOnVrmChange && prevVrm && prevVrm !== currentVrm) {
      store.clear()
    }
  }, [vrm, resetOnVrmChange, store])

  const calibrate = useCallback(
    (trackers: Partial<Record<TrackerRole, TrackerPose>>): TrackerCalibrationData | null => {
      if (!vrm) return null
      return store.calibrate(vrm, trackers, {
        spatialScale,
        minTrackers,
        roles,
      })
    },
    [vrm, store, spatialScale, minTrackers, roles],
  )

  const canCalibrate = useCallback(
    (trackers: Partial<Record<TrackerRole, TrackerPose>>): boolean => {
      if (!vrm) return false
      return canCalibrateTrackers(trackers, { minTrackers, roles })
    },
    [vrm, minTrackers, roles],
  )

  const clear = useCallback(() => {
    store.clear()
  }, [store])

  const status: TrackerCalibrationStatus = calibration ? 'calibrated' : 'uncalibrated'
  const isCalibrated = calibration !== null

  return useMemo(
    () => ({
      calibration,
      status,
      isCalibrated,
      calibrate,
      canCalibrate,
      clear,
      store,
    }),
    [calibration, status, isCalibrated, calibrate, canCalibrate, clear, store],
  )
}

/**
 * {@link TrackingInputSource} にキャリブレーション補正を適用した {@link CalibratedTrackingSource} を返すフック。
 *
 * @param source - ラップ元のトラッキング入力ソース。再レンダーで別インスタンスへ差し替えても追従する。
 * @param store - 参照するキャリブレーションストア。省略時は {@link defaultTrackerCalibrationStore}。
 * @returns 固定参照のキャリブレーション適用済みソース（{@link useTrackingInput} にそのまま渡せる）。
 */
export function useCalibratedTrackingSource(
  source: TrackingInputSource,
  store: TrackerCalibrationStore = defaultTrackerCalibrationStore,
): CalibratedTrackingSource {
  const sourceRef = useRef(source)
  sourceRef.current = source
  const storeRef = useRef(store)
  storeRef.current = store

  const [calibratedSource] = useState(() =>
    createCalibratedTrackingSource(
      {
        id: source.id,
        sample: (delta) => sourceRef.current.sample(delta),
      },
      () => storeRef.current.getCalibration(),
    ),
  )

  return calibratedSource
}
