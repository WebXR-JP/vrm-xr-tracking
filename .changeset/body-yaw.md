---
"@webxr-jp/vrm-xr-tracking": minor
---

腰（hips）の yaw を頭と両手の位置から推定して回せるようにする。

- `updateBodyYaw` / `resetBodyYaw`: 頭の yaw と両手のワールド位置から腰の yaw を求め、`hips` の回転に書く。目標との差が遊び（既定 20°）を超えた分だけなめらかに追い、頭との差は上限（既定 60°）までにする。設定は `DEFAULT_BODY_YAW`
- 計算部分 `computeHandsForwardYaw`・`computeTargetBodyYaw`・`stepBodyYaw` と、角度を ±π に丸める `wrapAngle` を公開した
- `xrLocalToWorldPosition`: XROrigin のローカル座標をワールド座標にする関数を公開した（`applyArmIKFromTransform` 内の変換を切り出した）
- 使うときは `applyUpperBodyRotation(vrm, wrapAngle(headYaw - bodyYaw), pitch, roll)` のように、頭と腰の差だけを上半身へ渡す
