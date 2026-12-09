---
'@webxr-jp/vrm-xr-tracking': minor
---

R3F v9 用の入口 `./react-r3f9` を追加する。4 つのトラッキング入力フックは `createTrackingHooks` ファクトリから供給し、r3f10 用 `./react`（`useFrame(cb, { phase: 'input' })`）と r3f9 用（`useFrame(cb, -1)`）で登録方法だけを切り替える。`./react` の公開 API は変わらない。
