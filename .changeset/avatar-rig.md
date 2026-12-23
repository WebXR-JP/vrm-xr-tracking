---
"@webxr-jp/vrm-xr-tracking": minor
---

HMD と両手の 3 点から全身の姿勢を作る `AvatarRig` を足す。

- 頭を横に向けると、体（腰）も少し遅れて付いていく。小さく見回しただけでは回さない（`DEFAULT_BODY_TURN`）
- 足を床に固定し、体が動いた・回ったら片足ずつ踏み替える。歩いている間はアニメーションの足に合わせる。部屋の中を歩いた分で `vrm.scene` を動かしても、足は床に残る
- 腕は鎖骨から動かし、肘の向きを手の位置と手首のひねりから決める。ひねりの半分を前腕に持たせる
- 深くしゃがむと背中を前へ倒す
- 手をトラッキングできていないときは、腕を下ろす

これまでの関数（`applyArmIKFromTransform`・`applyUpperBodyRotation`・`updateHipsFromHeadTracking` など）はそのまま使える。
