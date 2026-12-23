import type { VRM } from '@pixiv/three-vrm'
import {
  createVRMAnimationClip,
  type VRMAnimation,
  VRMAnimationLoaderPlugin,
} from '@pixiv/three-vrm-animation'
import {
  AmbientLight,
  type AnimationAction,
  AnimationMixer,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import {
  AvatarRig,
  applyArmIKFromTransform,
  applyHandRotationFromTransform,
  applyUpperBodyRotation,
  type ControllerTransform,
  createLegOnlyAnimationClip,
  extractHeadRotationFromCamera,
  getAvatarEyeWorldPosition,
  measureLegLength,
  updateHipsFromHeadTracking,
} from '../src'
import { loadVRMFromURL } from './loadVRM'
import { EYE_HEIGHT, MOTIONS, type Motion, type MotionFrame } from './motions'

/** 状態を持つ動きなので、時刻を動かしたら最初からこの刻みで計算し直す（いつ見ても同じ結果になる） */
const STEP = 1 / 60
const DEFAULT_VRM = '/local/sample.vrm'

/** 置いていなければ null（vite は無いファイルにも index.html を返すので、読めなかったものはすべて null にする） */
async function loadVRMA(path: string): Promise<VRMAnimation | null> {
  const loader = new GLTFLoader()
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser))
  try {
    const gltf = await loader.loadAsync(path)
    return gltf.userData.vrmAnimations?.[0] ?? null
  } catch {
    return null
  }
}

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const motionSelect = element<HTMLSelectElement>('motion')
const viewSelect = element<HTMLSelectElement>('view')
const timeInput = element<HTMLInputElement>('time')
const timeValue = element<HTMLSpanElement>('time-value')
const playButton = element<HTMLButtonElement>('play')

const VIEWS: Record<string, Vector3> = {
  front: new Vector3(0, 1.3, -3.4),
  side: new Vector3(3.4, 1.2, 0),
  back: new Vector3(0, 1.3, 3.4),
  top: new Vector3(0, 4, -0.8),
}

const renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
document.body.prepend(renderer.domElement)
const camera = new PerspectiveCamera(36, 1, 0.1, 50)

interface Stage {
  scene: Scene
  vrm: VRM
  /** 1 フレーム進める */
  step: (frame: MotionFrame, headOffset: Vector3) => void
  reset: () => void
}

const _offset = new Vector3()
const _sceneQuat = new Quaternion()

function toHeadOffset(vrm: VRM, frame: MotionFrame): Vector3 {
  // vrm.scene は Y 軸に 180° 回して置き、目の高さが EYE_HEIGHT になるよう縮尺を掛けてある
  const scale = vrm.scene.getWorldScale(new Vector3()).x
  return _offset
    .copy(frame.headPosition)
    .setY(frame.headPosition.y - EYE_HEIGHT)
    .applyQuaternion(vrm.scene.getWorldQuaternion(_sceneQuat).invert())
    .divideScalar(scale)
}

async function createStage(
  url: string,
  build: (vrm: VRM) => Pick<Stage, 'step' | 'reset'>,
): Promise<Stage> {
  const vrm = await loadVRMFromURL(url)
  const scene = new Scene()
  scene.background = new Color('#1e1f24')
  const light = new DirectionalLight('white', 1.5)
  light.position.set(1, 3, -2)
  scene.add(new AmbientLight('white', 0.9), light, new GridHelper(10, 20))
  const group = new Group()
  group.rotation.y = Math.PI
  group.add(vrm.scene)
  scene.add(group)
  scene.updateMatrixWorld(true)
  group.scale.setScalar(EYE_HEIGHT / getAvatarEyeWorldPosition(vrm).y)
  // 目が原点の真上に来るように置く（頭の回転の中心を、カメラの位置に合わせる）
  scene.updateMatrixWorld(true)
  group.position.z -= getAvatarEyeWorldPosition(vrm).z
  scene.updateMatrixWorld(true)
  return { scene, vrm, ...build(vrm) }
}

/** これまでの組み合わせ（XRift が使っていた順） */
function buildLegacy(vrm: VRM): Pick<Stage, 'step' | 'reset'> {
  const hipsPos = vrm.humanoid.getNormalizedBoneNode('hips')?.position.clone() ?? new Vector3()
  const legLength = measureLegLength(vrm)
  return {
    reset: () => vrm.humanoid.resetNormalizedPose(),
    step: (frame, headOffset) => {
      const head = extractHeadRotationFromCamera(vrm, frame.headRotation)
      applyUpperBodyRotation(vrm, head.yaw, head.pitch, head.roll)
      updateHipsFromHeadTracking(vrm, headOffset, hipsPos, false, legLength)
      vrm.scene.updateWorldMatrix(true, true)
      const { left, right } = frame.hands
      applyArmIKFromTransform(vrm, left, right, vrm.scene.getWorldQuaternion(_sceneQuat))
      applyHandRotationFromTransform(vrm, left, right)
      vrm.update(STEP)
    },
  }
}

/** 歩き・座りの脚のアニメーション（VRMA が置いてあれば） */
function createLegActions(vrm: VRM, mixer: AnimationMixer) {
  const action = (animation: VRMAnimation | null): AnimationAction | null =>
    animation && mixer.clipAction(createLegOnlyAnimationClip(animation, vrm))
  const hipsName = vrm.humanoid.getNormalizedBoneNode('hips')?.name
  const sitTracks = sitAnimation ? createVRMAnimationClip(sitAnimation, vrm).tracks : []
  return {
    walk: action(walkAnimation),
    sit: action(sitAnimation),
    sitHipsHeight:
      sitTracks.find((track) => track.name === `${hipsName}.position`)?.values[1] ?? null,
  }
}

function buildRig(vrm: VRM): Pick<Stage, 'step' | 'reset'> {
  const rig = new AvatarRig(vrm)
  const mixer = new AnimationMixer(vrm.scene)
  const legs = createLegActions(vrm, mixer)
  let current: AnimationAction | null = null
  const play = (next: AnimationAction | null) => {
    if (next === current) return
    current?.fadeOut(0.1)
    next?.reset().fadeIn(0.1).play()
    current = next
  }
  return {
    reset: () => {
      mixer.stopAllAction()
      current = null
      vrm.humanoid.resetNormalizedPose()
      rig.reset()
    },
    step: (frame, headOffset) => {
      const head = extractHeadRotationFromCamera(vrm, frame.headRotation)
      play(frame.isSeated ? legs.sit : frame.isMoving ? legs.walk : null)
      rig.beforeAnimation()
      mixer.update(STEP)
      rig.update(
        {
          headYaw: head.yaw,
          headPitch: head.pitch,
          headRoll: head.roll,
          headOffset,
          leftHand: frame.hands.left as ControllerTransform | null,
          rightHand: frame.hands.right as ControllerTransform | null,
          isMoving: frame.isMoving,
          seatedHipsHeight: frame.isSeated ? legs.sitHipsHeight : null,
        },
        STEP,
      )
      vrm.update(STEP)
    },
  }
}

const url = new URLSearchParams(window.location.search).get('vrm') ?? DEFAULT_VRM
const walkAnimation = await loadVRMA('/local/running.vrma')
const sitAnimation = await loadVRMA('/local/sitting_idle.vrma')
const stages = [await createStage(url, buildLegacy), await createStage(url, buildRig)]

let motion: Motion = MOTIONS[0]
let steps = 0
let isPlaying = true

function advance(): void {
  const frame = motion.sample(steps * STEP)
  for (const stage of stages) stage.step(frame, toHeadOffset(stage.vrm, frame))
  steps += 1
}

function seek(time: number): void {
  for (const stage of stages) stage.reset()
  steps = 0
  while (steps * STEP <= time) advance()
}

function setPlaying(value: boolean): void {
  isPlaying = value
  playButton.textContent = value ? '止める' : '動かす'
}

function selectMotion(id: string): void {
  motion = MOTIONS.find((m) => m.id === id) ?? MOTIONS[0]
  motionSelect.value = motion.id
  timeInput.max = String(motion.duration)
  seek(0)
}

function render(): void {
  const { innerWidth: width, innerHeight: height } = window
  renderer.setSize(width, height, false)
  renderer.setPixelRatio(window.devicePixelRatio)
  renderer.setScissorTest(true)
  camera.aspect = width / 2 / height
  camera.position.copy(VIEWS[viewSelect.value])
  camera.lookAt(0, viewSelect.value === 'top' ? 0.8 : 0.85, 0)
  camera.updateProjectionMatrix()
  stages.forEach((stage, i) => {
    renderer.setViewport((i * width) / 2, 0, width / 2, height)
    renderer.setScissor((i * width) / 2, 0, width / 2, height)
    renderer.render(stage.scene, camera)
  })
}

let last = performance.now()
let pending = 0
renderer.setAnimationLoop((now) => {
  pending = Math.min(0.1, pending + (now - last) / 1000)
  last = now
  while (isPlaying && pending >= STEP) {
    pending -= STEP
    if (steps * STEP > motion.duration) seek(0)
    advance()
  }
  if (!isPlaying) pending = 0
  timeInput.value = String(steps * STEP)
  timeValue.textContent = `${(steps * STEP).toFixed(2)}s`
  render()
})

for (const m of MOTIONS) motionSelect.add(new Option(m.label, m.id))
motionSelect.addEventListener('change', () => selectMotion(motionSelect.value))
playButton.addEventListener('click', () => setPlaying(!isPlaying))
timeInput.addEventListener('input', () => {
  setPlaying(false)
  seek(Number(timeInput.value))
})
selectMotion(MOTIONS[0].id)

// 自動の確認（スクリーンショット）から、時刻を決めて呼べるようにする
Object.assign(window, {
  showMotion: (id: string, time: number, view = 'front') => {
    setPlaying(false)
    viewSelect.value = view
    selectMotion(id)
    seek(time)
    render()
  },
})
