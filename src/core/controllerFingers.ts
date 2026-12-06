import { clampFingerCurl } from './fingerCurl.js'
import type { FingerCurls } from './types.js'

/**
 * 静電タッチセンサーが触れているだけで押されていないときの軽い曲げ量（0〜1）。
 * 実機（Quest Touch 等）での見た目を見ながら調整する仮値。
 */
export const CONTROLLER_TOUCH_CURL = 0.25

/** WebXR `xr-standard` マッピングのボタン配列における親指系ボタンの開始・終了インデックス */
const THUMB_BUTTON_START = 2
const THUMB_BUTTON_END = 5

/** コントローラーのボタン・タッチ状態から抽出した指合成用の正規化入力 */
export interface ControllerFingerInput {
  /** トリガー（人差し指）の押下・タッチ量（0〜1） */
  readonly trigger: number
  /** グリップ（中指・薬指・小指）の押下・タッチ量（0〜1） */
  readonly grip: number
  /** 親指系ボタン（スティック・タッチパッド・A/B/X/Y）の押下・タッチ量（0〜1） */
  readonly thumb: number
}

/** 書き込み先として受け取るミュータブルなコントローラー入力バッファ */
export interface MutableControllerFingerInput {
  trigger: number
  grip: number
  thumb: number
}

/**
 * コントローラーの入力状態から 5 本の指の曲がり具合（{@link FingerCurls}）を合成する関数型。
 *
 * @param input - 正規化済みのトリガー・グリップ・親指入力。
 * @param out - 結果を書き込む先。
 * @returns `out` と同一の {@link FingerCurls}。
 */
export type ControllerFingerSynthesizer = (
  input: ControllerFingerInput,
  out: FingerCurls,
) => FingerCurls

function readAnalogOrTouch(button: GamepadButton | undefined): number {
  if (!button) return 0
  if (button.value > 0) return clampFingerCurl(button.value)
  if (button.pressed) return 1
  return button.touched ? CONTROLLER_TOUCH_CURL : 0
}

function readThumbButtonState(buttons: readonly GamepadButton[]): number {
  let touched = false
  const end = Math.min(THUMB_BUTTON_END, buttons.length - 1)
  for (let i = THUMB_BUTTON_START; i <= end; i++) {
    const button = buttons[i]
    if (!button) continue
    if (button.pressed) return 1
    if (button.touched) touched = true
  }
  return touched ? CONTROLLER_TOUCH_CURL : 0
}

/**
 * WebXR コントローラーの {@link Gamepad} からトリガー・グリップ・親指入力を読み取る。
 *
 * @param gamepad - 対象コントローラーの `Gamepad`（未接続時は `null` / `undefined`）。
 * @param out - 結果を書き込む再利用バッファ。省略時は新規生成する。
 * @returns 読み取った入力。`gamepad` が無い、またはボタンが 0 個の場合は `null`。
 * @remarks
 * WebXR の `xr-standard` マッピング（0: trigger, 1: squeeze, 2〜5: touchpad/thumbstick/face buttons）を前提とする。
 */
export function readControllerFingerInput(
  gamepad: Gamepad | null | undefined,
  out: MutableControllerFingerInput = { trigger: 0, grip: 0, thumb: 0 },
): ControllerFingerInput | null {
  if (!gamepad || gamepad.buttons.length === 0) return null

  out.trigger = readAnalogOrTouch(gamepad.buttons[0])
  out.grip = readAnalogOrTouch(gamepad.buttons[1])
  out.thumb = readThumbButtonState(gamepad.buttons)
  return out
}

/**
 * コントローラー入力を 5 本の指の曲がり（0〜1）へ変換する既定の合成器。
 *
 * @param input - 正規化済みのトリガー・グリップ・親指入力。
 * @param out - 結果を書き込む先。
 * @returns `out` と同一の {@link FingerCurls}。
 */
export function synthesizeControllerFingers(
  input: ControllerFingerInput,
  out: FingerCurls,
): FingerCurls {
  const grip = clampFingerCurl(input.grip)
  out.thumb = clampFingerCurl(input.thumb)
  out.index = clampFingerCurl(input.trigger)
  out.middle = grip
  out.ring = grip
  out.little = grip
  return out
}

const _controllerInput: MutableControllerFingerInput = { trigger: 0, grip: 0, thumb: 0 }

/**
 * {@link Gamepad} から指の曲がりを読み取って {@link FingerCurls} へ合成する。
 *
 * @param gamepad - 対象コントローラーの `Gamepad`。
 * @param out - 合成結果を書き込む先の {@link FingerCurls}。
 * @param synthesizer - 指の合成ロジック。省略時は {@link synthesizeControllerFingers}。
 * @returns 有効なボタン入力を取得して `out` を更新した場合は `true`、入力が無い場合は `false`。
 */
export function readControllerFingers(
  gamepad: Gamepad | null | undefined,
  out: FingerCurls,
  synthesizer: ControllerFingerSynthesizer = synthesizeControllerFingers,
): boolean {
  const input = readControllerFingerInput(gamepad, _controllerInput)
  if (!input) return false
  synthesizer(input, out)
  return true
}
