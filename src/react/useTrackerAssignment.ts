import { useSyncExternalStore } from 'react'
import {
  defaultTrackerAssignmentStore,
  type TrackerAssignment,
  type TrackerAssignmentStore,
} from '../core/trackerAssignment.js'

/**
 * トラッカーの割り当てを購読する React フック。割り当ての変更は `store` のメソッドで行う。
 *
 * @param store - 購読するストア。省略時は {@link defaultTrackerAssignmentStore}。
 * @returns 現在の割り当て。変更のたびに再レンダーされる。
 */
export function useTrackerAssignment(
  store: TrackerAssignmentStore = defaultTrackerAssignmentStore,
): TrackerAssignment {
  return useSyncExternalStore(store.subscribe, store.getAssignment, store.getAssignment)
}
