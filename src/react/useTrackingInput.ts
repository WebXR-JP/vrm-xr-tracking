import { type RefObject, useRef, useState } from 'react'
import {
  type CompositeTrackingSourceEntry,
  createCompositeTrackingSource,
} from '../core/compositeSource.js'
import type { TrackingFrame, TrackingInputSource } from '../core/types.js'
import {
  createWebXRTrackingSource,
  DEFAULT_GRIP_TO_WRIST_OFFSET,
  type WebXRTrackingSourceOptions,
} from '../core/webxrSource.js'
import { type R3FFrameStateLike, resolveXRManager, useInputFrame } from './r3fAdapter.js'

/** {@link useWebXRTrackingSource} の設定 */
export type UseWebXRTrackingSourceOptions = Omit<
  WebXRTrackingSourceOptions,
  'getXR' | 'getFallbackCamera'
>

function resolveGripOffset(option: number | (() => number) | undefined): number {
  if (typeof option === 'function') return option()
  return option ?? DEFAULT_GRIP_TO_WRIST_OFFSET
}

/**
 * R3F のフレーム状態（`renderer.xr` / `gl.xr` / `camera`）を接続した WebXR トラッキングソースを返すフック。
 *
 * @param options - グリップオフセットや指読み取りの設定。`gripToWristOffset` は再レンダーごとに動的に反映される。
 * @returns WebXR 入力を正規化して返す {@link TrackingInputSource}。
 * @remarks
 * 同一コンポーネント内で {@link useTrackingInput} に渡す場合は、同フレーム内で最新状態を参照できるよう
 * 本フックを {@link useTrackingInput} より前に呼び出すこと。
 */
export function useWebXRTrackingSource(
  options?: UseWebXRTrackingSourceOptions,
): TrackingInputSource {
  const frameStateRef = useRef<R3FFrameStateLike | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options

  useInputFrame((state) => {
    frameStateRef.current = state
  })

  const [source] = useState(() =>
    createWebXRTrackingSource({
      id: options?.id,
      getXR: () => (frameStateRef.current ? resolveXRManager(frameStateRef.current) : undefined),
      getFallbackCamera: () => frameStateRef.current?.camera,
      gripToWristOffset: () => resolveGripOffset(optionsRef.current?.gripToWristOffset),
      readHandFingers: options?.readHandFingers,
      controllerFingers: options?.controllerFingers,
    }),
  )

  return source
}

/**
 * 1 つ以上の {@link TrackingInputSource} を優先度順（先勝ち）で合成し、
 * R3F の `input` フェーズで毎フレーム更新した最新 {@link TrackingFrame} を返すフック。
 *
 * @param sources - 優先度順に並べたトラッキング入力ソース（またはロール制限付きエントリ）の配列。
 * @returns 最新フレームを保持する固定参照の `RefObject`。すべてのソースが非アクティブなときは `null`。
 */
export function useTrackingInput(
  sources: readonly CompositeTrackingSourceEntry[],
): RefObject<TrackingFrame | null> {
  const sourcesRef = useRef(sources)
  sourcesRef.current = sources

  const [composite] = useState(() => createCompositeTrackingSource(() => sourcesRef.current))
  const frameRef = useRef<TrackingFrame | null>(null)

  useInputFrame((_state, delta) => {
    frameRef.current = composite.sample(delta)
  })

  return frameRef
}
