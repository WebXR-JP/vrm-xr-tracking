import type { VRM } from '@pixiv/three-vrm'
import { useCallback, useRef } from 'react'
import { applyFingerCurl, createFingerCurlStates, getFingerCurl } from '../core/fingerCurl.js'
import { SPREAD_FINGERS } from '../core/fingerSpread.js'
import { FINGER_NAMES } from '../core/handFingerCurl.js'
import type { FingerCurlData, FingerCurls, FingerSpread } from '../core/types.js'

/**
 * 指を寄せる速さ。ほかの人の値は 20fps・0.05 刻みでしか届かないので、
 * そのまま当てると指がカクつく
 */
const CURL_BLEND_SPEED = 20

const OPEN_HAND: FingerCurlData = { fingers: {} }

/** これより小さい曲がりは開いた手とみなす */
const REST_THRESHOLD = 0.001
/** これより小さい開き（度）は、指をそろえた手とみなす */
const SPREAD_REST_THRESHOLD = 0.05

const SIDES = ['left', 'right'] as const

function openFingers(): FingerCurls {
  return { thumb: 0, index: 0, middle: 0, ring: 0, little: 0 }
}

function closedSpread(): FingerSpread {
  return { index: 0, ring: 0, little: 0 }
}

/**
 * 同期される指の曲がり（{@link FingerCurlData}）を滑らかに補間してアバターに当てる。
 *
 * @remarks
 * 自分・ほかの人、デスクトップ・VR のどのレンダラーでも同じフックを使う。
 * 開いたままの手を当て終えたら、次に曲がりや開きが発生するまでボーン更新をスキップする。
 */
export function useFingerCurl({ vrm }: { vrm: VRM }) {
  const statesRef = useRef(createFingerCurlStates())
  // 今当てている曲がり（指ごとに寄せる）
  const currentRef = useRef<FingerCurlData>({
    fingers: { left: openFingers(), right: openFingers() },
    spread: { left: closedSpread(), right: closedSpread() },
  })
  // 開いたままの手を当て終えたら、次に曲がるまで触らない（人数ぶん毎フレーム30本を回さない）
  const isRestingRef = useRef(true)
  // アバターに当てる値（補間中の値を常に渡すことで、入力が途絶えたときも 0 へ滑らかに戻す）
  const applyRef = useRef<FingerCurlData>({ fingers: {}, spread: {} })

  const updateFingerCurl = useCallback(
    (target: FingerCurlData | undefined, delta: number) => {
      const goal = target ?? OPEN_HAND
      const current = currentRef.current
      const t = Math.min(1, CURL_BLEND_SPEED * delta)
      let isOpen = true
      for (const side of SIDES) {
        const fingers = current.fingers[side]
        if (!fingers) continue
        for (const finger of FINGER_NAMES) {
          fingers[finger] += (getFingerCurl(goal, side, finger) - fingers[finger]) * t
          if (fingers[finger] >= REST_THRESHOLD) isOpen = false
        }
        // 開き（届かなければそろえる）
        const spread = current.spread?.[side]
        if (!spread) continue
        for (const finger of SPREAD_FINGERS) {
          spread[finger] += ((goal.spread?.[side]?.[finger] ?? 0) - spread[finger]) * t
          if (Math.abs(spread[finger]) >= SPREAD_REST_THRESHOLD) isOpen = false
        }
      }

      if (isOpen && isRestingRef.current) return
      if (isOpen) {
        for (const side of SIDES) {
          const fingers = current.fingers[side]
          if (fingers) for (const finger of FINGER_NAMES) fingers[finger] = 0
          const spread = current.spread?.[side]
          if (spread) for (const finger of SPREAD_FINGERS) spread[finger] = 0
        }
      }
      const apply = applyRef.current
      for (const side of SIDES) {
        apply.fingers[side] = current.fingers[side]
      }
      apply.spread = current.spread
      applyFingerCurl(vrm, apply, statesRef.current)
      isRestingRef.current = isOpen
    },
    [vrm],
  )

  return { updateFingerCurl }
}
