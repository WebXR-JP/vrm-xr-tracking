import { type RefObject, useRef, useState } from 'react'
import {
  type CompositeTrackingSourceEntry,
  createCompositeTrackingSource,
} from '../core/compositeSource.js'
import type { TrackingFrame, TrackingInputSource } from '../core/types.js'
import {
  createWebXRBodyTrackingSource,
  DEFAULT_BODY_TRACKING_ROLES,
  type WebXRBodyTrackerRole,
  type WebXRBodyTrackingSourceOptions,
} from '../core/webxrBodySource.js'
import type { CameraPoseLike, XRManagerLike } from '../core/webxrSource.js'
import {
  createWebXRTrackingSource,
  DEFAULT_GRIP_TO_WRIST_OFFSET,
  type WebXRTrackingSourceOptions,
} from '../core/webxrSource.js'
import {
  createXRiftNativeTrackerSource,
  WIVRN_PICO_TRACKER_ROLE_MAP,
  type XRiftNativeTrackerSource,
  type XRiftNativeTrackerSourceOptions,
} from '../core/xriftNativeTrackerSource.js'

/**
 * R3F v9（`gl`）と v10（`renderer`）のフレーム状態に共通する最小構造。
 *
 * R3F のバージョンで `state.gl` と `state.renderer` のどちらに XR マネージャーが載るかが
 * 異なるため、フックはこの構造だけに依存し、実フレーム状態との変換は各入口で行う。
 */
export interface R3FFrameStateLike {
  readonly renderer?: { readonly xr?: XRManagerLike | null } | null
  readonly gl?: { readonly xr?: XRManagerLike | null } | null
  readonly camera: CameraPoseLike
}

/**
 * R3F のフレーム状態から XR マネージャーを取得する。
 *
 * @remarks
 * v10 WebGPU では `state.gl` が `null` で `state.renderer` に存在し、
 * v9 では `state.gl` に存在するため、`renderer` 優先でフォールバックする。
 */
export function resolveXRManager(state: R3FFrameStateLike): XRManagerLike | undefined {
  return (state.renderer ?? state.gl)?.xr ?? undefined
}

/**
 * R3F のバージョン差異を吸収するフレーム登録関数。
 *
 * r3f10 用入口は `useFrame(callback, { phase: 'input' })`、r3f9 用入口は
 * `useFrame(callback, -1)`（負の priority は描画を乗っ取らない）で実装する。
 * 後続の `update` フェーズの IK 計算が同フレームの最新値を読めるよう、
 * 描画より前の入力フェーズ相当で毎フレーム実行すること。
 */
export type UseInputFrame = (callback: (state: R3FFrameStateLike, delta: number) => void) => void

/** {@link useWebXRTrackingSource} の設定 */
export type UseWebXRTrackingSourceOptions = Omit<
  WebXRTrackingSourceOptions,
  'getXR' | 'getFallbackCamera'
>

/** {@link useWebXRBodyTrackingSource} の設定 */
export type UseWebXRBodyTrackingSourceOptions = Omit<WebXRBodyTrackingSourceOptions, 'getXR'>

/** {@link useXRiftNativeTrackerSource} の設定 */
export type UseXRiftNativeTrackerSourceOptions = Omit<XRiftNativeTrackerSourceOptions, 'getXR'>

/**
 * `createTrackingHooks` が供給するトラッキング入力フック一式。
 * r3f10 用 `./react` と r3f9 用 `./react-r3f9` の両入口が同じ契約を公開する。
 */
export interface TrackingHooks {
  /**
   * R3F のフレーム状態（`renderer.xr` / `gl.xr` / `camera`）を接続した WebXR トラッキングソースを返すフック。
   *
   * @param options - グリップオフセットや指読み取りの設定。`gripToWristOffset` は再レンダーごとに動的に反映される。
   * @returns WebXR 入力を正規化して返す {@link TrackingInputSource}。
   * @remarks
   * 同一コンポーネント内で {@link TrackingHooks.useTrackingInput} に渡す場合は、同フレーム内で最新状態を参照できるよう
   * 本フックを {@link TrackingHooks.useTrackingInput} より前に呼び出すこと。
   */
  readonly useWebXRTrackingSource: (options?: UseWebXRTrackingSourceOptions) => TrackingInputSource
  /**
   * R3F のフレーム状態（`renderer.xr` / `gl.xr`）を接続した WebXR Body Tracking ソースを返すフック。
   *
   * @param options - 対象部位ロール、足ピッチ補正、ステールタイムアウト等の設定。`roles` と `footPitchOffset` は再レンダーごとに動的に反映される。
   * @returns WebXR Body Tracking 入力を正規化して返す {@link TrackingInputSource}。
   * @remarks
   * 同一コンポーネント内で {@link TrackingHooks.useTrackingInput} に渡す場合は、同フレーム内で最新状態を参照できるよう
   * 本フックを {@link TrackingHooks.useTrackingInput} より前に呼び出すこと。
   */
  readonly useWebXRBodyTrackingSource: (
    options?: UseWebXRBodyTrackingSourceOptions,
  ) => TrackingInputSource
  /**
   * R3F のフレーム状態を接続した xrift-native のトラッカー入力ソース（`XRFrame.xriftGetTrackers`）を返すフック。
   *
   * @param options - ソース名、部位ヒントにするデバイス名 → 部位の表、割り当て。`roleMap` と `getAssignment` は再レンダーごとに動的に反映される。
   * @returns `createXRiftNativeTrackerSource` のソース。API が無いブラウザでは常に `null` を返す。
   * @remarks
   * 同一コンポーネント内で {@link TrackingHooks.useTrackingInput} に渡す場合は、本フックを {@link TrackingHooks.useTrackingInput} より前に呼び出すこと。
   */
  readonly useXRiftNativeTrackerSource: (
    options?: UseXRiftNativeTrackerSourceOptions,
  ) => XRiftNativeTrackerSource
  /**
   * 1 つ以上の {@link TrackingInputSource} を優先度順（先勝ち）で合成し、
   * 入力フェーズ相当で毎フレーム更新した最新 {@link TrackingFrame} を返すフック。
   *
   * @param sources - 優先度順に並べたトラッキング入力ソース（またはロール制限付きエントリ）の配列。
   * @returns 最新フレームを保持する固定参照の `RefObject`。すべてのソースが非アクティブなときは `null`。
   */
  readonly useTrackingInput: (
    sources: readonly CompositeTrackingSourceEntry[],
  ) => RefObject<TrackingFrame | null>
}

function resolveGripOffset(option: number | (() => number) | undefined): number {
  if (typeof option === 'function') return option()
  return option ?? DEFAULT_GRIP_TO_WRIST_OFFSET
}

function resolveBodyRoles(
  option: UseWebXRBodyTrackingSourceOptions['roles'],
): readonly WebXRBodyTrackerRole[] {
  if (typeof option === 'function') return option()
  return option ?? DEFAULT_BODY_TRACKING_ROLES
}

function resolveFootPitchOffset(
  option: UseWebXRBodyTrackingSourceOptions['footPitchOffset'],
): number {
  if (typeof option === 'function') return option()
  return option ?? 0
}

/**
 * 与えられたフレーム登録関数に結び付けたトラッキング入力フック一式を作る。
 *
 * @param useInputFrame - R3F バージョンごとのフレーム登録関数（r3f10 は input フェーズ、r3f9 は priority `-1`）。
 * @returns 4 つのトラッキング入力フック。登録先以外の振る舞いは入口によらず同一。
 */
export function createTrackingHooks(useInputFrame: UseInputFrame): TrackingHooks {
  function useWebXRTrackingSource(options?: UseWebXRTrackingSourceOptions): TrackingInputSource {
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

  function useWebXRBodyTrackingSource(
    options?: UseWebXRBodyTrackingSourceOptions,
  ): TrackingInputSource {
    const frameStateRef = useRef<R3FFrameStateLike | null>(null)
    const optionsRef = useRef(options)
    optionsRef.current = options

    useInputFrame((state) => {
      frameStateRef.current = state
    })

    const [source] = useState(() =>
      createWebXRBodyTrackingSource({
        id: options?.id,
        getXR: () => (frameStateRef.current ? resolveXRManager(frameStateRef.current) : undefined),
        roles: () => resolveBodyRoles(optionsRef.current?.roles),
        footPitchOffset: () => resolveFootPitchOffset(optionsRef.current?.footPitchOffset),
        staleTimeoutSeconds: options?.staleTimeoutSeconds,
      }),
    )

    return source
  }

  function useXRiftNativeTrackerSource(
    options?: UseXRiftNativeTrackerSourceOptions,
  ): XRiftNativeTrackerSource {
    const frameStateRef = useRef<R3FFrameStateLike | null>(null)
    const optionsRef = useRef(options)
    optionsRef.current = options

    useInputFrame((state) => {
      frameStateRef.current = state
    })

    const [source] = useState(() =>
      createXRiftNativeTrackerSource({
        id: options?.id,
        getXR: () => (frameStateRef.current ? resolveXRManager(frameStateRef.current) : undefined),
        roleMap: () => {
          const roleMap = optionsRef.current?.roleMap
          return typeof roleMap === 'function'
            ? roleMap()
            : (roleMap ?? WIVRN_PICO_TRACKER_ROLE_MAP)
        },
        getAssignment: () => optionsRef.current?.getAssignment?.() ?? null,
      }),
    )

    return source
  }

  function useTrackingInput(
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

  return {
    useWebXRTrackingSource,
    useWebXRBodyTrackingSource,
    useXRiftNativeTrackerSource,
    useTrackingInput,
  }
}
