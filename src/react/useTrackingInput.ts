import { useInputFrame } from './r3fAdapter.js'
import { createTrackingHooks } from './trackingHooks.js'

const {
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
  useXRiftNativeTrackerSource,
} = createTrackingHooks(useInputFrame)

export type { R3FFrameStateLike } from './r3fAdapter.js'

export type {
  TrackingHooks,
  UseInputFrame,
  UseWebXRBodyTrackingSourceOptions,
  UseWebXRTrackingSourceOptions,
  UseXRiftNativeTrackerSourceOptions,
} from './trackingHooks.js'
export {
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
  useXRiftNativeTrackerSource,
}
