---
"@webxr-jp/vrm-xr-tracking": minor
---

xrift-native の `XRFrame.xriftGetTrackers()`（OpenXR の `XR_MNDX_xdev_space`）から、WebSocket などの中継なしで外部 FBT トラッカー（WiVRn 経由の PICO Motion Tracker など）の姿勢を読む `createXRiftNativeTrackerSource` と React フック `useXRiftNativeTrackerSource` を追加する。

- デバイス名 → 部位の表は `roleMap` で渡す。既定は WiVRn + PICO Motion Tracker の順（`WIVRN_PICO_TRACKER_ROLE_MAP`）。`hips=#1,leftFoot=#6` 形式の指定を表にする `parseTrackerRoleMapSpec` も追加した
- API が無いブラウザや XR の外では `sample()` が `null` を返すので、`createCompositeTrackingSource` にほかのソースと並べたままでよい。API の有無は `hasXRiftNativeTrackers(frame)` で調べられる
- 回転はトラッカー本体の向きなので、`createCalibratedTrackingSource`（`useCalibratedTrackingSource`）で包んでキャリブレーションしてから使う
