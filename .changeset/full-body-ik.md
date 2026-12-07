---
"@webxr-jp/vrm-xr-tracking": minor
---

フルボディトラッキング（6〜11 点 FBT）の全身 IK と肘・膝ポール制御を追加する。

- 腰・胸・背骨・首・頭・脚（Two-Bone IK）・足首回転・腕・手を一括更新する `applyFullBodyTracking`、脚 IK の `applyLegIK`・`applyFootRotation`、および身体トラッカー有無を判定する `hasFullBodyTrackers` を追加した
- `solveTwoBoneIK` と `applyArmIK` を拡張し、`leftElbow` / `rightElbow` トラッカー位置を肘のポールベクトルとして反映できるようにした
