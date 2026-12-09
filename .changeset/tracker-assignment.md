---
"@webxr-jp/vrm-xr-tracking": minor
---

デバイスの種類によらず任意のトラッカーを FBT に使えるよう、トラッカーを部位へ割り当てる層を追加する。

- デバイス単位の入力 `DeviceTrackingSource` と、それを部位単位の入力にする `createAssignedTrackingSource` を追加した。部位は 手動の割り当て → デバイスの部位ヒント → 自動割り当て の順で決まる
- `autoAssignTrackers` / `createTrackerAssignmentStore` で、T ポーズのトラッカー位置をアバターの期待位置と突き合わせて部位を推定する（最小コスト割り当て）。割り当ては JSON で保存でき、`parseTrackerAssignment` で読み戻せる
- xrift-native のトラッカーをデバイス単位で読む `createXRiftNativeDeviceSource` を追加した。`createXRiftNativeTrackerSource` はその上に割り当て層を重ねた形になり、`roleMap` は部位ヒントとして扱う。`getAssignment` で手動・自動の割り当てを渡せる
- xrift-native のデバイスのキーは「名前 (シリアル)」になり、表に無いトラッカーも `getDeviceFrame()` で一覧できる
- 立ち位置と部位の期待位置を求める `resolveCalibrationBodyFrame` / `getExpectedTrackerPosition` と、React フック `useTrackerAssignment` を追加した
