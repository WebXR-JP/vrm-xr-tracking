import { describe, expect, it } from 'vitest'
import {
  CONTROLLER_TOUCH_CURL,
  readControllerFingerInput,
  readControllerFingers,
  synthesizeControllerFingers,
} from '../controllerFingers.js'
import type { FingerCurls } from '../types.js'

interface ButtonSpec {
  value?: number
  pressed?: boolean
  touched?: boolean
}

function createMockGamepad(buttons: ButtonSpec[]): Gamepad {
  // ADR: ブラウザの Gamepad / GamepadButton は DOM 読取専用型のため、テストで参照する最小プロパティのみ定義する。
  return {
    buttons: buttons.map((b) => ({
      value: b.value ?? (b.pressed ? 1 : 0),
      pressed: b.pressed ?? false,
      touched: b.touched ?? false,
    })),
  } as unknown as Gamepad
}

function emptyCurls(): FingerCurls {
  return { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 }
}

describe('readControllerFingerInput', () => {
  it('gamepad が null/undefined またはボタンが空のときは null を返す', () => {
    expect(readControllerFingerInput(null)).toBeNull()
    expect(readControllerFingerInput(undefined)).toBeNull()
    expect(readControllerFingerInput(createMockGamepad([]))).toBeNull()
  })

  it('トリガーとグリップはアナログ値、押下、タッチ状態の優先順で読み取る', () => {
    const analog = createMockGamepad([{ value: 0.65 }, { value: 0.4 }])
    expect(readControllerFingerInput(analog)).toEqual({
      trigger: 0.65,
      grip: 0.4,
      thumb: 0,
    })

    const touched = createMockGamepad([{ touched: true }, { pressed: true }])
    expect(readControllerFingerInput(touched)).toEqual({
      trigger: CONTROLLER_TOUCH_CURL,
      grip: 1,
      thumb: 0,
    })
  })

  it('親指は buttons[2..5] のいずれかが pressed なら 1、touched のみなら CONTROLLER_TOUCH_CURL', () => {
    const touchedThumb = createMockGamepad([{}, {}, {}, { touched: true }])
    expect(readControllerFingerInput(touchedThumb)?.thumb).toBe(CONTROLLER_TOUCH_CURL)

    const pressedThumb = createMockGamepad([{}, {}, {}, { touched: true }, { pressed: true }])
    expect(readControllerFingerInput(pressedThumb)?.thumb).toBe(1)

    // 範囲外の buttons[6] は親指入力として扱わない
    const extraButton = createMockGamepad([{}, {}, {}, {}, {}, {}, { pressed: true }])
    expect(readControllerFingerInput(extraButton)?.thumb).toBe(0)
  })
})

describe('synthesizeControllerFingers', () => {
  it('親指・人差し指・残り3本へマッピングし、範囲外の値を 0〜1 に収める', () => {
    const out = emptyCurls()
    synthesizeControllerFingers({ thumb: 1.5, trigger: 0.4, grip: -0.2 }, out)

    expect(out).toEqual({
      thumb: 1,
      index: 0.4,
      middle: 0,
      ring: 0,
      little: 0,
    })
  })
})

describe('readControllerFingers', () => {
  it('有効な gamepad から FingerCurls を合成し、カスタム合成器も差し替えられる', () => {
    const out = emptyCurls()
    const gamepad = createMockGamepad([{ value: 0.8 }, { value: 0.5 }, { touched: true }])

    expect(readControllerFingers(gamepad, out)).toBe(true)
    expect(out).toEqual({
      thumb: CONTROLLER_TOUCH_CURL,
      index: 0.8,
      middle: 0.5,
      ring: 0.5,
      little: 0.5,
    })

    // カスタム合成器で全指を揃える例
    const custom = readControllerFingers(gamepad, out, (input, dst) => {
      dst.thumb = input.grip
      dst.index = input.grip
      dst.middle = input.grip
      dst.ring = input.grip
      dst.little = input.grip
      return dst
    })
    expect(custom).toBe(true)
    expect(out).toEqual({ thumb: 0.5, index: 0.5, middle: 0.5, ring: 0.5, little: 0.5 })
  })

  it('gamepad が無効なときは false を返し、出力先を書き換えない', () => {
    const out: FingerCurls = { thumb: 0.3, index: 0.3, middle: 0.3, ring: 0.3, little: 0.3 }
    expect(readControllerFingers(null, out)).toBe(false)
    expect(out.index).toBe(0.3)
  })
})
