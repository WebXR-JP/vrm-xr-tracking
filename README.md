# @webxr-jp/vrm-xr-tracking

WebXR の HMD とコントローラー（またはハンドトラッキング）で VRM 1.0 アバターを動かすためのライブラリです。three.js と three-vrm だけで動く計算と、React Three Fiber 用のフックを含みます。

[XRift](https://xrift.net) の VR モードで使っている実装を切り出したものです。

## できること

- **トラッカー抽象化と合成**: `TrackingInputSource`（WebXR 入力、WebXR Body Tracking 入力 `createWebXRBodyTrackingSource`、外部 FBT トラッカー向け `createTrackerSource`、優先度順合成 `createCompositeTrackingSource`）で 6DoF / 3DoF 姿勢を正規化し、部位ロールごとの `TrackingFrame` へ揃えて扱う
- **6 点以上 FBT トラッカーキャリブレーション**: 6 点以上のトラッキング（6 / 8 / 11 点 FBT）時に直立 T ポーズから身体トラッカー（`hips` / `chest` / `leftElbow` / `rightElbow` / `leftKnee` / `rightKnee` / `leftFoot` / `rightFoot`）の装着位置・回転オフセットを算出（`calibrateTrackers` / `createTrackerCalibrationStore` / `useTrackerCalibration`）し、`createCalibratedTrackingSource`（`useCalibratedTrackingSource`）で毎フレーム自動補正する。3 点トラッキングではキャリブレーション不要のまま動作する
- **腕の IK**: 手の姿勢へ肩・肘・手首を合わせる（Two-Bone IK、肘は重力方向へ逃がす）
- **手の向き**: 正規化済みの手首姿勢を VRM 1.0 手首ボーンへ当てる（`applyHandRotation`）
- **握りの中心 → 手首**: `gripSpace` の原点（握りこぶしの中心）に手首を合わせると手が前に出るので、入力層（`createWebXRTrackingSource` の `gripToWristOffset`）で手首位置へ正規化する
- **上半身と腰**: 頭の向きを背骨・胸・頭に分けて回し、下を向くと背中を spine・chest・upperChest の 3 か所でなめらかな弧に曲げ（upperChest が無いアバターでは chest に足す）、残りの傾きの一部を首（neck）に持たせる（曲げる量は `applyUpperBodyRotation` の 5 つ目の引数 `TorsoBendConfig` で差し替えられる。既定は `DEFAULT_TORSO_BEND`。`upperChest`・`neck` も毎フレーム書く）。腰はアバターの目がカメラの位置に来るところへ置く（下を向くと腰が後ろへ逃げて足元が見える）。胸を視界の外へ出すため、下を向いたときは体を最大 12cm 後ろへ引き（`TorsoBendConfig.pullBack`）、腰を最大 6cm 落として屈伸する（`TorsoBendConfig.kneeDrop`）。その分アバターの目はカメラより後ろ・下へずれる（`pullBack: 0`・`kneeDrop: 0` で目がカメラに一致する）。`updateHipsFromHeadTracking` の 6 つ目の引数に `applyUpperBodyRotation` と同じ config を渡す。しゃがみ・屈伸では、足が床に残る角度で膝を曲げる（`computeKneeBendAngles`。腰の落ちた量から遊び `KNEE_BEND_DEADZONE` を引き、曲げ始めは `KNEE_BEND_SOFTNESS` でなめらかに立ち上げる。遊び以下に戻ると脚をまっすぐに戻す。`updateHipsFromHeadTracking` は `applyUpperBodyRotation` の後に呼ぶ）
- **身長ベースの空間スケールとフロア基準トラッキング**: ユーザー身長データ（`defaultUserHeightStore` / `createUserHeightStore` / `useUserHeight`）とアバター身長計測（`measureAvatarHeight` / `useSpatialScale`）から WebXR トラッキング空間のスケール倍率を自動決定する。キャリブレーションは行わず、WebXR 参照空間（`local-floor` 等）のフロア位置をそのまま採用し、`computeHeadOffsetFromRestPose` で基本姿勢からの頭移動量を求める
- **指の曲げ**: 指ごとの 0〜1 の値（`FingerCurlData.fingers`）で指を握る（アニメーションと重ねても曲がりが溜まらない）。ハンドトラッキングでは関節から指ごとの曲がり・開きを求め、コントローラー入力ではトリガー・グリップ・親指ボタンから指の形を合成する

VRM 0.x には対応していません。0.x のモデルは読み込む前に 1.0 へ変換してください。

## インストール

```bash
npm install @webxr-jp/vrm-xr-tracking
```

peerDependencies: `three`, `@pixiv/three-vrm`, `@pixiv/three-vrm-animation`。
フック（`@webxr-jp/vrm-xr-tracking/react`）を使うときは `react`, `@react-three/fiber`（v10）も必要です。

## 使い方

```tsx
import {
  applyArmIK,
  applyHandRotation,
  applyUpperBodyRotation,
  computeHeadOffsetFromRestPose,
  extractHeadRotationFromCamera,
  getAvatarRestHipsPosition,
  measureLegLength,
  updateHipsFromHeadTracking,
} from '@webxr-jp/vrm-xr-tracking'
import {
  useFingerCurl,
  useSpatialScale,
  useTrackingInput,
  useWebXRTrackingSource,
} from '@webxr-jp/vrm-xr-tracking/react'

function TrackedAvatar({ vrm }: { vrm: VRM }) {
  // ユーザー身長とアバター身長から空間スケールを自動決定（XROrigin の scale に渡す）
  const { scale: spatialScale } = useSpatialScale(vrm)
  // WebXR 入力ソース（HMD・コントローラー／ハンドトラッキング）
  const webxr = useWebXRTrackingSource()
  // 外部トラッカーを合成したい場合は createTrackerSource() 等を並べる
  const frameRef = useTrackingInput([webxr])
  const { updateFingerCurl } = useFingerCurl({ vrm })

  useFrame((state, delta) => {
    const camera = state.renderer.xr.getCamera()
    const head = extractHeadRotationFromCamera(vrm, camera.quaternion)
    applyUpperBodyRotation(vrm, head.yaw, head.pitch, head.roll)

    // キャリブレーションなしで、参照空間のフロア基準（XROrigin のスケールのみ適用）で腰を追従させる
    const initialHipsPos = getAvatarRestHipsPosition(vrm)
    const headOffset = computeHeadOffsetFromRestPose(vrm, camera.position)
    updateHipsFromHeadTracking(vrm, headOffset, initialHipsPos, false, measureLegLength(vrm))

    const frame = frameRef.current
    if (frame) {
      vrm.scene.updateWorldMatrix(true, true)
      const sceneWorldQuat = vrm.scene.getWorldQuaternion(new Quaternion())
      const space = { scale: spatialScale }
      applyArmIK(vrm, frame.trackers, sceneWorldQuat, space)
      applyHandRotation(vrm, frame.trackers)
      updateFingerCurl(frame.fingers, delta)
    }
    vrm.update(delta)
  })

  return <primitive object={vrm.scene} />
}
```

`dev/TrackedAvatar.tsx`（および `dev/App.tsx`）に、WebXR 参照空間のフロア位置をそのまま使い、`XROrigin` に空間スケールを適用する例があります。

### WebXR Body Tracking（Quest Browser 等）での全身トラッキング

WebXR セッションで `'body-tracking'`（`@react-three/xr` では `createXRStore({ bodyTracking: true })`）を有効にし、`useWebXRBodyTrackingSource()`（core では `createWebXRBodyTrackingSource`）を `useWebXRTrackingSource()` の後ろに並べて合成します。頭・手・指は高精度な HMD／コントローラー／ハンドトラッキングが優先され、腰・胸・肘・膝・足が `XRFrame.body` から供給されます。

```tsx
import { createXRStore } from '@react-three/xr'
import { applyFullBodyTracking, hasFullBodyTrackers } from '@webxr-jp/vrm-xr-tracking'
import {
  useFingerCurl,
  useSpatialScale,
  useTrackingInput,
  useWebXRBodyTrackingSource,
  useWebXRTrackingSource,
} from '@webxr-jp/vrm-xr-tracking/react'

const store = createXRStore({ bodyTracking: true })

function BodyTrackedAvatar({ vrm }: { vrm: VRM }) {
  const { scale: spatialScale } = useSpatialScale(vrm)
  const webxr = useWebXRTrackingSource()
  const body = useWebXRBodyTrackingSource()
  const frameRef = useTrackingInput([webxr, body])
  const { updateFingerCurl } = useFingerCurl({ vrm })

  useFrame((_state, delta) => {
    const frame = frameRef.current
    if (frame && hasFullBodyTrackers(frame.trackers)) {
      applyFullBodyTracking(vrm, frame.trackers, {
        space: { scale: spatialScale },
        delta,
      })
      updateFingerCurl(frame.fingers, delta)
    }
    vrm.update(delta)
  })

  return <primitive object={vrm.scene} />
}
```

### xrift-native での外部トラッカー（中継なし）

xrift-native（Servo ベースのネイティブクライアント）は、OpenXR ランタイム（WiVRn / Monado）の汎用トラッカーを `XRFrame.xriftGetTrackers(referenceSpace)` で返します。`useXRiftNativeTrackerSource()`（core では `createXRiftNativeTrackerSource`）を `useWebXRTrackingSource()` の後ろに並べると、WebSocket などの中継なしで腰・肘・膝・足のトラッカーを使えます。API が無いブラウザでは常に `null` を返すので、ほかのソースと並べたままで構いません。

```tsx
const webxr = useWebXRTrackingSource()
const native = useXRiftNativeTrackerSource() // 既定は WiVRn + PICO Motion Tracker の順
const [composite] = useState(() => createCompositeTrackingSource([webxr, native]))
const calibratedSource = useCalibratedTrackingSource(composite)
const frameRef = useTrackingInput([calibratedSource])
```

- `roleMap` はデバイス名 → 部位の表で、部位ヒントとして使います（`parseTrackerRoleMapSpec('hips=#1,leftFoot=#6')` の `#N` は `WiVRn Generic Tracker #N` の略）。表に無いトラッカーは、次の節の割り当てで部位を決めます
- 回転はトラッカー本体の向きなので、キャリブレーション（`calibrate()`）を通してから使います

### 任意のトラッカーを部位へ割り当てる

部位を知らないトラッカー（VIVE Tracker など）は、デバイス単位の入力（`DeviceTrackingSource`）を割り当て層で部位に当てて使います。部位は次の優先順で決まります。

1. 手動の割り当て（`store.assign(key, role)`。`role` を `null` にするとそのトラッカーを使わない）
2. デバイスの部位ヒント（`roleMap` など、runtime やデバイスが知っている部位）
3. 自動割り当て（`store.autoAssign(...)`。T ポーズのトラッカー位置をアバターの期待位置と突き合わせる）

```tsx
const assignmentStore = useState(() => createTrackerAssignmentStore())[0]
const native = useXRiftNativeTrackerSource({ getAssignment: assignmentStore.getAssignment })
const assignment = useTrackerAssignment(assignmentStore) // UI 表示用

// T ポーズのタイミングで: 部位を推定し、次のフレームで calibrate() する
const devices = native.getDeviceFrame()?.devices ?? []
const head = calibratedSource.getRawFrame()?.trackers.head
if (head?.position) assignmentStore.autoAssign(vrm, devices, head, { spatialScale })
```

- 自動割り当ての結果が入力ソースに反映されるのは次の `sample()` からです。キャリブレーションは 1 フレーム待ってから行います
- 割り当ては JSON にそのまま保存できます。読み戻すときは `parseTrackerAssignment()` で検証してから `store.setAssignment()` に渡します
- xrift-native 以外の経路は、`DeviceTrackingSource` を実装して `createAssignedTrackingSource(source, getAssignment)` で包みます

### 6 点以上トラッキング時のトラッカーキャリブレーション

6 点以上のトラッカー（腰・両足などの身体トラッカーを含む FBT 構成）を使う場合は、`useCalibratedTrackingSource`（core では `createCalibratedTrackingSource`）で入力ソースをラップし、ユーザーが直立 T ポーズを取ったタイミングで `calibrate()` を呼び出します。再キャリブレーション時は二重補正を防ぐため `calibratedSource.getRawFrame()?.trackers` を渡してください。

```tsx
import { createCompositeTrackingSource, createTrackerSource } from '@webxr-jp/vrm-xr-tracking'
import {
  useCalibratedTrackingSource,
  useSpatialScale,
  useTrackerCalibration,
  useTrackingInput,
  useWebXRTrackingSource,
} from '@webxr-jp/vrm-xr-tracking/react'

function FbtAvatar({ vrm, fbtSource }: { vrm: VRM; fbtSource: ReturnType<typeof createTrackerSource> }) {
  const { scale: spatialScale } = useSpatialScale(vrm)
  const webxr = useWebXRTrackingSource()
  const [composite] = useState(() => createCompositeTrackingSource([webxr, fbtSource]))
  const calibratedSource = useCalibratedTrackingSource(composite)
  const frameRef = useTrackingInput([calibratedSource])
  const { isCalibrated, canCalibrate, calibrate, clear } = useTrackerCalibration(vrm, {
    spatialScale,
  })

  const handleCalibrate = () => {
    const rawTrackers = calibratedSource.getRawFrame()?.trackers
    if (rawTrackers && canCalibrate(rawTrackers)) {
      calibrate(rawTrackers)
    }
  }
  // ...
}
```

### 座標の前提

- アバターは VRM 1.0 の正規化ボーン（`getNormalizedBoneNode`）を動かします。`vrm.update()` の前に呼んでください
- `vrm.scene` は Y 軸に 180° 回して、アバターがカメラと同じ -Z を向くように置く前提です（three-vrm の例と同じ置き方）

## 開発

```bash
npm install
npm run dev     # 確認ページ（http://localhost:5173）
npm test
npm run lint
npm run typecheck
```

### 確認ページ

`npm run dev` で開くページで、VRM 1.0 を選んで動かし方を選びます。

- **見本のポーズ**（VR に入らずに見る）: T ポーズ・手を前に出す・気をつけなどを選ぶと、WebXR の仕様どおりの wrist をハンドトラッキングとして渡してアバターを動かします
- **XR の入力**: 「VR に入る」を押すと、アバターが HMD とコントローラー（か手）について動きます
- 本当の手（水色）とアバターの手（橙）の向きを矢印で出し、指先・手のひらのずれを角度で出します（10° 以内なら緑）。「見る位置」で手に寄れます
- **実機のログで試す**: XRift が Sentry に送っているログ（xr input snapshot・tracking calibration）の属性を貼ると、その端末の手の形で見本のポーズを取ります。端末の wrist が仕様からどれだけずれているかと、指ごとの曲がりも出ます（アバターの指も曲がります）

- VR 機材が無いときは [IWER](https://github.com/meta-quest/immersive-web-emulation-runtime)（Quest 3 のエミュレーター）が自動で入ります。画面の DevUI でコントローラーを動かせます
- 「握りの中心から手首へ戻す（gripToWristOffset）」で、コントローラーのときの手首の合わせ方を切り替えて見比べられます
- `?vrm=<URL>` で最初から読み込めます。`dev/public/local/` に置いたファイルは `?vrm=/local/<名前>.vrm` で読めます（このフォルダは git に入りません）
- 実機で見るときは、同じネットワークのヘッドセットのブラウザから開いてください（WebXR には HTTPS が要ります）

### 手元のアプリで試す

`npm link` だと three が二重になって型が合わなくなるので、パックしたものを入れます。

```bash
npm run build && npm pack
```

```bash
cd <アプリのディレクトリ> && npm install <作った .tgz のパス>
```

## リリース（Changesets）

`package.json` の `version` は手で上げません。利用者に影響する変更を入れる PR には changeset を足します（`npx changeset`、または `.changeset/<任意の名前>.md` を直接書く）。

```md
---
"@webxr-jp/vrm-xr-tracking": patch
---

ハンドトラッキングで手首が折れるのを直す
```

- 種類の目安（0.x の間）: 機能追加・破壊的変更は `minor`、バグ修正などは `patch`
- 本文は CHANGELOG とリリース PR にそのまま載るので、利用者向けに書く
- ドキュメントや CI だけの変更には changeset は不要
- 流れ: PR を main にマージ → `chore: release packages` PR が自動で作られる（更新される）→ それをマージすると GitHub Actions が npm に公開する

## ライセンス

MIT
