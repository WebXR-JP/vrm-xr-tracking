---
"@webxr-jp/vrm-xr-tracking": minor
---

WebXR Body Tracking（`XRFrame.body`）から全身 8 部位のトラッカー姿勢を読み取る `createWebXRBodyTrackingSource` と React フック `useWebXRBodyTrackingSource` を追加する。

- ランタイム間のジョイント軸規約の違いに依存しないよう、腰・胸・足の正規化回転をジョイント位置から再構成するヘルパー（`computeHipsRotationFromJoints` / `computeChestRotationFromJoints` / `computeFootRotationFromJoints`）を追加した
- `createWebXRTrackingSource` と `createCompositeTrackingSource` で合成することで、HMD・手・指は従来の WebXR 入力を優先しつつ `hips` / `chest` / `leftElbow` / `rightElbow` / `leftKnee` / `rightKnee` / `leftFoot` / `rightFoot` を `applyFullBodyTracking` へ供給できる
