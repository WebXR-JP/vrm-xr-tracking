---
"@webxr-jp/vrm-xr-tracking": minor
---

R3F 依存を薄いアダプタに隔離し、姿勢更新ロジックを R3F 非依存のコア API へ切り出す。

- R3F 非依存の姿勢更新ロジック `createVRTransformsUpdater`（および `VRTransformsUpdater` / `XRManagerLike` / `CameraPoseLike`）をルートエントリーからエクスポートした
- `@react-three/fiber` 依存（import パス・v9 の `state.gl` と v10 の `state.renderer` の差異・フレームループ登録）を内部アダプタ `src/react/r3fAdapter.ts` に隔離した
- `useVRControllerPositions`: `createVRTransformsUpdater` と `r3fAdapter` を使うように整理し、セッション終了時の `transformsRef.current` の `null` クリア、インスタンスごとの状態分離、`isPresenting` 中の `xr.getCamera()` 参照に対応した
