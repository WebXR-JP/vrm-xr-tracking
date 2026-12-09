---
"@webxr-jp/vrm-xr-tracking": minor
---

ユーザー身長データの保持と、ユーザー身長・アバター身長に基づく空間スケールの自動決定を追加し、キャリブレーションを廃止して WebXR 参照空間のフロア位置をそのまま採用する仕様へ変更する。

- ユーザー身長の保持・空間スケール算出 API（`createUserHeightStore` / `defaultUserHeightStore` / `measureAvatarEyeHeight` / `measureAvatarHeight` / `computeSpatialScale` / `clampUserHeight`）を追加した
- React フック `useUserHeight`・`useSpatialScale`（`@webxr-jp/vrm-xr-tracking/react`）を追加した
- フロア基準で基本姿勢からの頭移動量を求める `getAvatarRestHipsPosition`・`getAvatarRestEyePosition`・`computeHeadOffsetFromRestPose` を追加した
- `xrLocalToWorldPosition` が `position` や `rotation` 省略時でも `scale` のみの空間変換を適用するよう修正した
- キャリブレーション関連 API（`calculateXROriginOffset`・`worldToLocalOffset`・`updatePoseStabilityCount`・`POSE_*` 定数）を削除した
