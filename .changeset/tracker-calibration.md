---
"@webxr-jp/vrm-xr-tracking": minor
---

6 点以上のトラッキング（6 / 8 / 11 点 FBT）時に身体トラッカーの装着位置・回転オフセットをキャリブレーションし、毎フレームのトラッキング入力へ適用する機能と API を追加する。

- 身体トラッカーのキャリブレーション計算・適用・状態管理 API（`calibrateTrackers` / `applyTrackerCalibration` / `applyTrackerPoseCalibration` / `canCalibrateTrackers` / `countActiveTrackers` / `extractHeadingYaw` / `createTrackerCalibrationStore` / `defaultTrackerCalibrationStore` / `createCalibratedTrackingSource`）を追加した
- 基本姿勢での任意ボーン位置を取得する `getAvatarRestBonePosition` を追加した
- React フック `useTrackerCalibration`・`useCalibratedTrackingSource`（`@webxr-jp/vrm-xr-tracking/react`）を追加した
