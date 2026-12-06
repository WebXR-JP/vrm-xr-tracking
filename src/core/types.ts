import type { Quaternion, Vector3 } from 'three'

/** 11 点 FBT（3 / 6 / 8 / 11 点）をカバーするトラッカー部位ロール */
export const TRACKER_ROLES = [
  'head',
  'leftHand',
  'rightHand',
  'hips',
  'chest',
  'leftElbow',
  'rightElbow',
  'leftKnee',
  'rightKnee',
  'leftFoot',
  'rightFoot',
] as const

/** トラッカーが対応する身体部位ロール */
export type TrackerRole = (typeof TRACKER_ROLES)[number]

/** 6DoF（位置と回転の両方を持つ）のトラッカー姿勢 */
export interface Pose6DoF {
  readonly position: Vector3
  readonly rotation: Quaternion
}

/** 3DoF（回転のみ: 生 IMU トラッカー等）のトラッカー姿勢 */
export interface RotationOnlyPose {
  readonly position: null
  readonly rotation: Quaternion
}

/** 3DoF（位置のみ: カメラ推定キーポイントや肘・膝ポール等）のトラッカー姿勢 */
export interface PositionOnlyPose {
  readonly position: Vector3
  readonly rotation: null
}

/**
 * 1 部位のトラッカー姿勢（トラッキング空間ローカル座標、単位は m）。
 *
 * @remarks
 * 位置と回転の少なくとも一方が必ず存在する。未検出の部位はマップから省略する。
 * 回転の正規化規約は、ユーザーが `-Z` を向いた直立 T ポーズ（前 `-Z`・上 `+Y`・右 `+X`）を単位クォータニオンとする。
 */
export type TrackerPose = Pose6DoF | RotationOnlyPose | PositionOnlyPose

/** 1 フレーム分の正規化済みトラッキング入力 */
export interface TrackingFrame {
  /** 検出中の部位ごとの姿勢（未検出の部位はプロパティを持たない） */
  readonly trackers: Partial<Record<TrackerRole, TrackerPose>>
  /** 指の曲がり・開き（対応ソースがある場合のみ） */
  readonly fingers?: FingerCurlData
}

/** トラッキング入力を供給するソースの共通インターフェース */
export interface TrackingInputSource {
  /** 識別・デバッグ用の名前（例: `'webxr'`, `'slimevr'`, `'simulation'`） */
  readonly id: string
  /**
   * 現フレームの最新入力を取得する。非アクティブ（未接続・XR セッション外など）のときは `null`。
   *
   * @param delta - 前フレームからの経過時間（秒）。ステール判定等に使用する。
   * @returns 正規化済みのフレーム。呼び出し側は返却オブジェクトをフレームを跨いで保持せず、必要に応じてコピーする。
   */
  sample(delta: number): TrackingFrame | null
  /** ソースが保持する購読やリソースを解放する */
  dispose?(): void
}

/** トラッキング空間（Playspace / XROrigin ローカル）からワールド空間への変換 */
export interface TrackingSpaceTransform {
  readonly position?: Vector3
  readonly rotation?: Quaternion
  /**
   * トラッキング空間のスケール倍率（ユーザー身長とアバター身長から算出する空間スケール等）。
   *
   * @defaultValue `1`
   */
  readonly scale?: number
}

/** 指の名前 */
export type FingerName = 'thumb' | 'index' | 'middle' | 'ring' | 'little'

/** 指ごとの曲がり具合（0=開く、1=握る） */
export type FingerCurls = Record<FingerName, number>

/** 開きを見る指（中指を基準にするので中指と、別に動く親指は入れない） */
export type SpreadFingerName = 'index' | 'ring' | 'little'

/**
 * 指の開き（度）。手のひらの面で、中指から見て親指の側が +。
 * 自然に開いた手で、人差し指 +5〜10・薬指 -3〜7・小指 -8〜15 くらい
 */
export type FingerSpread = Record<SpreadFingerName, number>

/** 手の指の曲がり具合（0=開く、1=握る）と開き */
export interface FingerCurlData {
  /** 左右それぞれの指ごとの曲がり */
  fingers: Partial<Record<'left' | 'right', FingerCurls>>
  /** 指の開き（対応ソースがある場合のみ。無ければ開かない） */
  spread?: Partial<Record<'left' | 'right', FingerSpread>>
}
