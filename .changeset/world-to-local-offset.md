---
"@webxr-jp/vrm-xr-tracking": patch
---

`worldToLocalOffset` の回転が逆向きだったのを直す。体が正面・真後ろ以外を向いた状態でキャリブレーションすると、カメラとアバターが水平にずれていた。
