/**
 * R3F v9 用の入口（`@webxr-jp/vrm-xr-tracking/react-r3f9`）。
 *
 * r3f10 用の `./react` と同じ 4 フック・指・空間スケール・キャリブレーションを公開するが、
 * フレーム登録は r3f9 の `useFrame(callback, -1)` に結び付ける。
 * r3f9 は priority が正の登録があると自動描画を止めて描画ループを乗っ取るため、
 * 描画に影響しない負の priority で入力フェーズ相当として登録する。
 *
 * @packageDocumentation
 */
import { useFrame } from '@react-three/fiber'
import {
  createTrackingHooks,
  type R3FFrameStateLike,
  type UseInputFrame,
} from '../react/trackingHooks.js'

export type {
  R3FFrameStateLike,
  TrackingHooks,
  UseInputFrame,
  UseWebXRBodyTrackingSourceOptions,
  UseWebXRTrackingSourceOptions,
  UseXRiftNativeTrackerSourceOptions,
} from '../react/trackingHooks.js'
export { useFingerCurl } from '../react/useFingerCurl.js'
export {
  type SpatialScaleState,
  type UserHeightState,
  type UseSpatialScaleOptions,
  useSpatialScale,
  useUserHeight,
} from '../react/useSpatialScale.js'
export { useTrackerAssignment } from '../react/useTrackerAssignment.js'
export {
  type TrackerCalibrationState,
  type UseTrackerCalibrationOptions,
  useCalibratedTrackingSource,
  useTrackerCalibration,
} from '../react/useTrackerCalibration.js'

const useR3F9InputFrame: UseInputFrame = (callback) => {
  useFrame((state, delta) => {
    // ADR: R3F v9 の RootState は `gl`・`camera` を実行時に持ち、`state.gl.xr` は
    // `XRManagerLike` と構造的に互換である。R3F 内部の型差異は境界で吸収するため、
    // ここでは `unknown` を経由して最小構造へ変換する（`as` の根拠は上記の通り）。
    callback(state as unknown as R3FFrameStateLike, delta)
  }, -1)
}

const {
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
  useXRiftNativeTrackerSource,
} = createTrackingHooks(useR3F9InputFrame)

export {
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
  useXRiftNativeTrackerSource,
}
