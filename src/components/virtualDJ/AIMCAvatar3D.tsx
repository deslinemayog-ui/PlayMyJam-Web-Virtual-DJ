import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRM, VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { Loader2, Volume2, Sparkles } from 'lucide-react';
import type { AIMCEventType } from '@/lib/playServerApi';
import type { LiveMouthTelemetry } from '@/lib/geminiLiveMC';
import {
  STARTER_VRM_AVATARS,
  loadCustomAvatarBlob,
  loadCustomAvatarPhoto,
  normalizeAvatarModelUrl,
  resolvePublicAssetUrl,
  type AIMCAvatarConfig,
} from '@/lib/avatarStore';
import type { PhotoFaceRig } from '@/lib/photoFaceDetector';

export interface AvatarModelStatus {
  loading: boolean;
  error: string | null;
  label: string;
  hasLipSyncMorphs: boolean;
}

export interface AIMCAvatar3DProps {
  config: AIMCAvatarConfig;
  fileVersion?: number;
  isSpeaking: boolean;
  isGenerating?: boolean;
  isMusicPlaying?: boolean;
  currentEventType?: AIMCEventType | null;
  currentLine?: string;
  mcName?: string;
  getMouthTelemetry?: () => LiveMouthTelemetry;
  externalTelemetryRef?: React.MutableRefObject<LiveMouthTelemetry>;
  className?: string;
  compact?: boolean;
  showStatusOverlay?: boolean;
  /** Keep rendering at reduced FPS even when occluded (used for OBS / TikTok pop-out stage capture) */
  allowBackgroundRender?: boolean;
  onModelStatusChange?: (status: AvatarModelStatus) => void;
}

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

interface CustomGlbRig {
  root: THREE.Object3D;
  headBone: THREE.Object3D | null;
  neckBone: THREE.Object3D | null;
  spineBone: THREE.Object3D | null;
  headBaseRot: THREE.Euler;
  spineBaseRot: THREE.Euler;
  aa: MorphBinding[];
  oh: MorphBinding[];
  ou: MorphBinding[];
  ee: MorphBinding[];
  jaw: MorphBinding[];
  blink: MorphBinding[];
  smile: MorphBinding[];
  browUp: MorphBinding[];
  hasLipSync: boolean;
}

interface BuiltinAvatarRig {
  root: THREE.Group;
  headGroup: THREE.Group;
  upperLip: THREE.Mesh;
  lowerLip: THREE.Mesh;
  mouthCavity: THREE.Mesh;
  voiceEqBars: THREE.Mesh[];
  leftEyeLid: THREE.Mesh;
  rightEyeLid: THREE.Mesh;
  leftBrow: THREE.Mesh;
  rightBrow: THREE.Mesh;
  micGroup: THREE.Group;
  headphoneRings: THREE.Mesh[];
  haloRing: THREE.Mesh;
  accentMaterials: THREE.MeshStandardMaterial[];
}

interface TalkingPhotoRig {
  root: THREE.Group;
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  texture: THREE.Texture;
  faceRig: PhotoFaceRig;
  planeWidth: number;
  planeHeight: number;
}

const PHOTO_VERTEX_SHADER = /* glsl */ `
  uniform vec2 uFaceCenter;
  uniform vec2 uFaceRadius;
  uniform float uHasFace;
  uniform float uSpeakEnergy;
  uniform float uTime;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec3 pos = position;
    if (uHasFace > 0.5) {
      vec2 d = (uv - uFaceCenter) / max(uFaceRadius, vec2(0.06));
      float r2 = dot(d, d);
      float faceDepth = exp(-r2 * 1.15) * 0.24;
      float noseLift = exp(-r2 * 4.8) * 0.065;
      float chestMask = smoothstep(uFaceCenter.y, uFaceCenter.y - uFaceRadius.y * 1.7, uv.y);
      float breath = sin(uTime * 2.1) * 0.012 * chestMask;
      pos.z += faceDepth + noseLift + breath + uSpeakEnergy * 0.02 * exp(-r2 * 1.5);
    } else {
      vec2 d = (uv - vec2(0.5)) * 2.0;
      pos.z += exp(-dot(d, d) * 0.9) * 0.1 + uSpeakEnergy * 0.02;
    }
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const PHOTO_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uMap;
  uniform float uHasFace;
  uniform vec2 uMouthCenter;
  uniform vec2 uMouthHalfSize;
  uniform float uChinBottomY;
  uniform vec2 uLeftEye;
  uniform vec2 uLeftEyeSize;
  uniform vec2 uRightEye;
  uniform vec2 uRightEyeSize;
  uniform float uHeadTiltRad;
  uniform float uMouthOpen;
  uniform float uMouthRound;
  uniform float uMouthWide;
  uniform float uSmile;
  uniform float uBlink;
  uniform float uSpeakEnergy;
  uniform vec3 uAccentColor;
  uniform float uClubGlow;
  varying vec2 vUv;

  vec2 rot2(vec2 p, float a) {
    float c = cos(a);
    float s = sin(a);
    return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  }

  vec2 applyEyeBlink(vec2 uv, vec2 eyeCenter, vec2 eyeSize, float blink) {
    if (blink <= 0.005) return uv;
    vec2 rel = (uv - eyeCenter) / max(eyeSize, vec2(0.006));
    float d2 = dot(rel, rel);
    if (d2 >= 1.45) return uv;
    float mask = smoothstep(1.45, 0.12, d2) * blink;
    // Pull real upper-eyelid skin pixels smoothly down across the eye
    float lidSourceY = eyeCenter.y + eyeSize.y * 1.15;
    float shiftY = max(0.0, lidSourceY - uv.y) * mask * 0.92;
    return vec2(uv.x, clamp(uv.y + shiftY, 0.002, 0.998));
  }

  void main() {
    vec2 sampleUv = vUv;
    float mouthInteriorMix = 0.0;
    vec3 mouthInteriorColor = vec3(0.08, 0.022, 0.032);
    float lashShade = 0.0;

    if (uHasFace > 0.5) {
      // 1. Natural eyelid blinks sampling the photo's real upper-eyelid skin
      vec2 preBlinkUv = sampleUv;
      sampleUv = applyEyeBlink(sampleUv, uLeftEye, uLeftEyeSize, uBlink);
      sampleUv = applyEyeBlink(sampleUv, uRightEye, uRightEyeSize, uBlink);

      // Subtle natural eyelash crease when closed
      if (uBlink > 0.25) {
        vec2 le = (preBlinkUv - uLeftEye) / max(uLeftEyeSize, vec2(0.006));
        vec2 re = (preBlinkUv - uRightEye) / max(uRightEyeSize, vec2(0.006));
        float lLine = exp(-pow((le.y + 0.15) * 4.5, 2.0)) * smoothstep(1.05, 0.2, abs(le.x));
        float rLine = exp(-pow((re.y + 0.15) * 4.5, 2.0)) * smoothstep(1.05, 0.2, abs(re.x));
        lashShade = max(lLine, rLine) * uBlink * 0.28;
      }

      // 2. Real-time Lip-Sync, Jaw Drop, Vowel Rounding & Hype Smile
      vec2 mLocal = rot2(vUv - uMouthCenter, -uHeadTiltRad);
      float mouthHalfW = max(uMouthHalfSize.x, 0.02);
      float lipThick = max(uMouthHalfSize.y, 0.01);
      float nx = mLocal.x / mouthHalfW;

      // Vowel horizontal shaping: 'oh'/'ou' puckers lips inward, 'ee'/smile widens slightly
      float cornerMask = exp(-pow(mLocal.x / (mouthHalfW * 1.45), 2.0)) * exp(-pow(mLocal.y / (lipThick * 2.8), 2.0));
      float horizScale = 1.0 + uMouthRound * 0.24 - (uMouthWide * 0.12 + uSmile * 0.08);
      mLocal.x = mix(mLocal.x, mLocal.x * horizScale, cornerMask);

      // Gentle smile lift at left & right mouth corners on gifts/joins/hype
      float cornerLift = uSmile * lipThick * 0.55 * exp(-pow((abs(nx) - 0.85) * 2.1, 2.0)) * exp(-pow(mLocal.y / (lipThick * 2.2), 2.0));
      mLocal.y -= cornerLift;

      // Mouth opening curve anchored at exact lip corners (nx = -1 and nx = +1)
      float arch = pow(max(0.0, 1.0 - nx * nx), 0.72);
      float openAmp = uMouthOpen * max(mouthHalfW * 0.46, lipThick * 1.55);
      float upperLift = openAmp * 0.22 * arch;
      float lowerDrop = openAmp * 0.94 * arch;

      if (openAmp > 0.0015) {
        if (abs(nx) < 1.0 && mLocal.y < upperLift && mLocal.y > -lowerDrop) {
          // Inside the parted mouth gap: shaded cavity + subtle upper teeth + warm inner tone
          float gapH = max(0.002, upperLift + lowerDrop);
          float vNorm = clamp((mLocal.y + lowerDrop) / gapH, 0.0, 1.0); // 0 = bottom lip, 1 = top lip
          float edgeY = min(smoothstep(0.0, 0.18, vNorm), smoothstep(1.0, 0.82, vNorm));
          float edgeX = smoothstep(1.0, 0.82, abs(nx));
          mouthInteriorMix = edgeX * edgeY * smoothstep(0.0015, 0.0055, gapH);

          // Deep natural throat shadow
          float depthShade = 0.45 + 0.55 * smoothstep(0.0, 0.85, abs(nx));
          vec3 cavity = vec3(0.11, 0.028, 0.042) * (1.2 - depthShade * 0.5);

          // Subtle shaded upper teeth peeking cleanly under upper lip
          float teethMask = smoothstep(0.56, 0.78, vNorm) * smoothstep(0.98, 0.84, vNorm) * smoothstep(0.86, 0.35, abs(nx));
          vec3 teethCol = vec3(0.84, 0.79, 0.72) * (0.85 - 0.25 * abs(nx));
          // Soft tongue hint near bottom of wide 'aa' vowels
          float tongueMask = smoothstep(0.45, 0.08, vNorm) * smoothstep(0.75, 0.2, abs(nx)) * smoothstep(0.25, 0.85, uMouthOpen);
          vec3 tongueCol = vec3(0.44, 0.16, 0.19);

          mouthInteriorColor = mix(cavity, tongueCol, tongueMask * 0.42);
          mouthInteriorColor = mix(mouthInteriorColor, teethCol, teethMask * 0.72);
        } else if (mLocal.y <= -lowerDrop) {
          // Lower lip + chin drop down organically together as one articulated jaw!
          float distBelow = -lowerDrop - mLocal.y;
          float chinSpan = max(0.08, (uMouthCenter.y - uChinBottomY) * 1.45);
          float jawVert = smoothstep(chinSpan, 0.0, distBelow);
          float jawHoriz = exp(-pow(mLocal.x / (mouthHalfW * 1.85), 2.0));
          float shiftUp = lowerDrop * jawVert * jawHoriz;
          mLocal.y += shiftUp;
        } else if (mLocal.y >= upperLift) {
          // Subtle upper-lip rise without distorting the nose
          float distAbove = mLocal.y - upperLift;
          float upVert = smoothstep(lipThick * 2.4, 0.0, distAbove);
          float upHoriz = exp(-pow(mLocal.x / (mouthHalfW * 1.35), 2.0));
          mLocal.y -= upperLift * upVert * upHoriz;
        }
      }

      // Map deformed local mouth coordinates back into photo UV space
      vec2 mouthSampleUv = uMouthCenter + rot2(mLocal, uHeadTiltRad);
      // Preserve eye-blink displacement cleanly outside the mouth/jaw zone
      float eyeZone = 0.0;
      if (uBlink > 0.005) {
        float ld = length((vUv - uLeftEye) / max(uLeftEyeSize, vec2(0.006)));
        float rd = length((vUv - uRightEye) / max(uRightEyeSize, vec2(0.006)));
        eyeZone = max(smoothstep(1.5, 0.9, ld), smoothstep(1.5, 0.9, rd));
      }
      sampleUv = mix(clamp(mouthSampleUv, vec2(0.002), vec2(0.998)), sampleUv, eyeZone);
    }

    vec4 texColor = texture2D(uMap, sampleUv);
    texColor.rgb *= (1.0 - lashShade);
    texColor.rgb = mix(texColor.rgb, mouthInteriorColor, mouthInteriorMix * texColor.a);

    // Subtle reactive neon stage rim glow in Club mode
    if (uClubGlow > 0.5 && texColor.a > 0.05) {
      float edgeDist = length((vUv - vec2(0.5)) * vec2(1.15, 1.0));
      float rim = smoothstep(0.45, 0.88, edgeDist) * (0.14 + uSpeakEnergy * 0.24);
      texColor.rgb += uAccentColor * rim;
    }

    gl_FragColor = texColor;
  }
`;

const MAX_PHOTO_TEXTURE_DIM = 1024;

function loadPhotoTexture(blob: Blob): Promise<{ texture: THREE.Texture; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      URL.revokeObjectURL(url);
      const natW = img.naturalWidth || 512;
      const natH = img.naturalHeight || 512;

      // Downscale huge smartphone portraits (e.g. 4032x3024 = 48MB VRAM) to <= 1024px (~3MB VRAM)
      let source: HTMLImageElement | HTMLCanvasElement = img;
      let finalW = natW;
      let finalH = natH;
      if (natW > MAX_PHOTO_TEXTURE_DIM || natH > MAX_PHOTO_TEXTURE_DIM) {
        const scale = MAX_PHOTO_TEXTURE_DIM / Math.max(natW, natH);
        finalW = Math.max(64, Math.round(natW * scale));
        finalH = Math.max(64, Math.round(natH * scale));
        const offscreen = document.createElement('canvas');
        offscreen.width = finalW;
        offscreen.height = finalH;
        const ctx2d = offscreen.getContext('2d');
        if (ctx2d) {
          ctx2d.imageSmoothingEnabled = true;
          ctx2d.imageSmoothingQuality = 'high';
          ctx2d.drawImage(img, 0, 0, finalW, finalH);
          source = offscreen;
        }
      }

      const texture = new THREE.Texture(source);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      resolve({
        texture,
        width: finalW,
        height: finalH,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode photo image.'));
    };
    img.src = url;
  });
}

function buildTalkingPhotoRig(
  texture: THREE.Texture,
  faceRig: PhotoFaceRig,
  width: number,
  height: number,
  accentHex: string,
  isClubBackdrop: boolean
): TalkingPhotoRig {
  const aspect = Math.max(0.45, Math.min(2.2, width / Math.max(1, height)));
  const planeHeight = 1.85;
  const planeWidth = planeHeight * aspect;
  // 32x32 segments keeps smooth Gaussian 3D depth with 3x fewer vertices than 56x56
  const geometry = new THREE.PlaneGeometry(planeWidth, planeHeight, 32, 32);

  const material = new THREE.ShaderMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    uniforms: {
      uMap: { value: texture },
      uHasFace: { value: faceRig.detected ? 1.0 : 0.0 },
      uFaceCenter: { value: new THREE.Vector2(faceRig.faceCenter[0], faceRig.faceCenter[1]) },
      uFaceRadius: { value: new THREE.Vector2(faceRig.faceRadius[0], faceRig.faceRadius[1]) },
      uMouthCenter: { value: new THREE.Vector2(faceRig.mouthCenter[0], faceRig.mouthCenter[1]) },
      uMouthHalfSize: { value: new THREE.Vector2(faceRig.mouthHalfSize[0], faceRig.mouthHalfSize[1]) },
      uChinBottomY: { value: faceRig.chinBottomY },
      uLeftEye: { value: new THREE.Vector2(faceRig.leftEye[0], faceRig.leftEye[1]) },
      uLeftEyeSize: { value: new THREE.Vector2(faceRig.leftEyeSize[0], faceRig.leftEyeSize[1]) },
      uRightEye: { value: new THREE.Vector2(faceRig.rightEye[0], faceRig.rightEye[1]) },
      uRightEyeSize: { value: new THREE.Vector2(faceRig.rightEyeSize[0], faceRig.rightEyeSize[1]) },
      uHeadTiltRad: { value: faceRig.headTiltRad },
      uMouthOpen: { value: 0 },
      uMouthRound: { value: 0 },
      uMouthWide: { value: 0 },
      uSmile: { value: 0.1 },
      uBlink: { value: 0 },
      uSpeakEnergy: { value: 0 },
      uTime: { value: 0 },
      uAccentColor: { value: new THREE.Color(accentHex || '#f59e0b') },
      uClubGlow: { value: isClubBackdrop ? 1.0 : 0.0 },
    },
    vertexShader: PHOTO_VERTEX_SHADER,
    fragmentShader: PHOTO_FRAGMENT_SHADER,
  });

  const mesh = new THREE.Mesh(geometry, material);
  const root = new THREE.Group();
  root.add(mesh);

  return {
    root,
    mesh,
    material,
    texture,
    faceRig,
    planeWidth,
    planeHeight,
  };
}

function framePhotoCamera(
  camera: THREE.PerspectiveCamera,
  rig: TalkingPhotoRig,
  framing: AIMCAvatarConfig['framing']
): void {
  const { faceRig, planeWidth, planeHeight } = rig;
  const focusUvX = faceRig.detected ? faceRig.faceCenter[0] : 0.5;
  const focusUvY = faceRig.detected ? faceRig.faceCenter[1] : 0.52;

  const worldX = (focusUvX - 0.5) * planeWidth;
  const worldY = (focusUvY - 0.5) * planeHeight;

  const fovRad = THREE.MathUtils.degToRad(camera.fov);
  const fullFitDist = (planeHeight * 0.5) / Math.tan(fovRad * 0.5);

  let targetDist = fullFitDist * 0.94;
  let lookX = worldX * 0.35;
  let lookY = worldY * 0.35;

  if (faceRig.detected) {
    const faceWorldH = faceRig.faceRadius[1] * 2 * planeHeight;
    if (framing === 'closeup') {
      targetDist = Math.min(fullFitDist * 0.92, Math.max(0.85, (faceWorldH * 0.92) / Math.tan(fovRad * 0.5)));
      lookX = worldX * 0.85;
      lookY = worldY * 0.85;
    } else if (framing === 'bust') {
      targetDist = Math.min(fullFitDist * 0.94, Math.max(1.15, (faceWorldH * 1.45) / Math.tan(fovRad * 0.5)));
      lookX = worldX * 0.55;
      lookY = worldY * 0.55 - faceWorldH * 0.1;
    } else {
      targetDist = fullFitDist * 0.98;
      lookX = 0;
      lookY = 0;
    }
  } else if (framing === 'closeup') {
    targetDist = fullFitDist * 0.72;
  } else if (framing === 'bust') {
    targetDist = fullFitDist * 0.88;
  }

  camera.position.set(lookX, lookY, targetDist);
  camera.lookAt(lookX, lookY, 0);
}

function disposeMaterialAndTextures(mat: THREE.Material): void {
  // Dispose every Texture attached directly on the material (map, normalMap, emissiveMap, MToon maps, etc.)
  for (const val of Object.values(mat as unknown as Record<string, unknown>)) {
    if (val && typeof val === 'object' && (val as THREE.Texture).isTexture) {
      const tex = val as THREE.Texture;
      if (tex.image && typeof (tex.image as ImageBitmap).close === 'function') {
        try {
          (tex.image as ImageBitmap).close();
        } catch {
          // ignore
        }
      }
      tex.dispose();
    }
  }
  // Dispose textures bound inside ShaderMaterial uniforms
  const shaderMat = mat as THREE.ShaderMaterial;
  if (shaderMat.uniforms) {
    for (const uniform of Object.values(shaderMat.uniforms)) {
      const val = uniform?.value as THREE.Texture | undefined;
      if (val && typeof val === 'object' && val.isTexture) {
        if (val.image && typeof (val.image as ImageBitmap).close === 'function') {
          try {
            (val.image as ImageBitmap).close();
          } catch {
            // ignore
          }
        }
        val.dispose();
      }
    }
  }
  mat.dispose();
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        if (m) disposeMaterialAndTextures(m);
      });
    } else if (mat) {
      disposeMaterialAndTextures(mat);
    }
  });
}

function buildBuiltinDJAvatar(accentHex: string): BuiltinAvatarRig {
  const root = new THREE.Group();
  const accentColor = new THREE.Color(accentHex || '#f59e0b');
  const accentMaterials: THREE.MeshStandardMaterial[] = [];

  const createAccentMat = (emissiveIntensity = 1.15) => {
    const mat = new THREE.MeshStandardMaterial({
      color: accentColor.clone(),
      emissive: accentColor.clone(),
      emissiveIntensity,
      roughness: 0.25,
      metalness: 0.65,
    });
    accentMaterials.push(mat);
    return mat;
  };

  // Materials
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0x5c3621,
    roughness: 0.52,
    metalness: 0.05,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: 0x141218,
    roughness: 0.85,
    metalness: 0.08,
  });
  const jacketMat = new THREE.MeshStandardMaterial({
    color: 0x1b1936,
    roughness: 0.62,
    metalness: 0.18,
  });
  const shirtMat = new THREE.MeshStandardMaterial({
    color: 0x0f1022,
    roughness: 0.72,
    metalness: 0.1,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xf6c343,
    roughness: 0.22,
    metalness: 0.92,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: 0x202235,
    roughness: 0.3,
    metalness: 0.78,
  });
  const lipMat = new THREE.MeshStandardMaterial({
    color: 0x422216,
    roughness: 0.45,
    metalness: 0.04,
  });
  const cavityMat = new THREE.MeshStandardMaterial({
    color: 0x1e090c,
    roughness: 0.9,
  });
  const scleraMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.2,
  });
  const irisMat = new THREE.MeshStandardMaterial({
    color: 0x160f0c,
    roughness: 0.15,
  });

  // Reactive Neon Halo Ring behind MC
  const haloMat = createAccentMat(1.25);
  const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.68, 0.018, 16, 64), haloMat);
  haloRing.position.set(0, 1.48, -0.35);
  root.add(haloRing);

  // Shoulders & Club Hoodie / Jacket Bust
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.42, 0.62, 28), jacketMat);
  torso.position.set(0, 0.9, 0);
  torso.scale.set(1.25, 1, 0.76);
  root.add(torso);

  const leftShoulder = new THREE.Mesh(new THREE.SphereGeometry(0.21, 20, 16), jacketMat);
  leftShoulder.position.set(-0.37, 1.07, 0);
  leftShoulder.scale.set(1.15, 0.85, 0.85);
  root.add(leftShoulder);

  const rightShoulder = new THREE.Mesh(new THREE.SphereGeometry(0.21, 20, 16), jacketMat);
  rightShoulder.position.set(0.37, 1.07, 0);
  rightShoulder.scale.set(1.15, 0.85, 0.85);
  root.add(rightShoulder);

  // Inner chest tee
  const chestV = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.34, 16), shirtMat);
  chestV.rotation.x = Math.PI;
  chestV.position.set(0, 1.04, 0.21);
  chestV.scale.set(1, 1, 0.3);
  root.add(chestV);

  // Hoodie Collar + Neon Trim
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.055, 14, 32), jacketMat);
  collar.rotation.x = Math.PI / 2 + 0.2;
  collar.position.set(0, 1.2, 0.02);
  root.add(collar);

  const collarTrim = new THREE.Mesh(
    new THREE.TorusGeometry(0.205, 0.012, 12, 32),
    createAccentMat(0.95)
  );
  collarTrim.rotation.x = Math.PI / 2 + 0.22;
  collarTrim.position.set(0, 1.22, 0.03);
  root.add(collarTrim);

  // Gold DJ Chain & Medallion
  const chain = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.013, 10, 32), goldMat);
  chain.rotation.x = Math.PI / 2 + 0.55;
  chain.position.set(0, 1.11, 0.12);
  root.add(chain);

  const medallion = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.014, 24), goldMat);
  medallion.rotation.x = Math.PI / 2 - 0.15;
  medallion.position.set(0, 0.97, 0.28);
  root.add(medallion);

  // Neck
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.115, 0.22, 20), skinMat);
  neck.position.set(0, 1.28, 0);
  root.add(neck);

  // Articulated Head Group
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 1.48, 0);
  root.add(headGroup);

  // Sculpted Head & Jaw
  const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.245, 32, 28), skinMat);
  cranium.scale.set(0.94, 1.08, 0.97);
  cranium.position.set(0, 0.05, 0);
  headGroup.add(cranium);

  const jaw = new THREE.Mesh(new THREE.SphereGeometry(0.185, 24, 20), skinMat);
  jaw.scale.set(0.92, 0.88, 0.94);
  jaw.position.set(0, -0.075, 0.03);
  headGroup.add(jaw);

  // Ears
  const earGeo = new THREE.SphereGeometry(0.048, 14, 12);
  const leftEar = new THREE.Mesh(earGeo, skinMat);
  leftEar.scale.set(0.55, 1.15, 0.85);
  leftEar.position.set(-0.225, 0.02, -0.01);
  headGroup.add(leftEar);

  const rightEar = new THREE.Mesh(earGeo, skinMat);
  rightEar.scale.set(0.55, 1.15, 0.85);
  rightEar.position.set(0.225, 0.02, -0.01);
  headGroup.add(rightEar);

  // Stylized Crown Hair / Fresh Fade + Locs Top
  const hairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.252, 28, 22, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  hairCap.scale.set(0.95, 1.06, 0.99);
  hairCap.position.set(0, 0.075, -0.01);
  headGroup.add(hairCap);

  const locGeo = new THREE.CapsuleGeometry(0.026, 0.09, 6, 10);
  const locCoords: Array<[number, number, number, number, number]> = [
    [-0.12, 0.28, 0.06, 0.35, -0.25],
    [-0.04, 0.31, 0.09, 0.25, -0.05],
    [0.05, 0.31, 0.08, 0.28, 0.1],
    [0.13, 0.27, 0.05, 0.38, 0.28],
    [-0.15, 0.24, -0.04, -0.2, -0.4],
    [0.15, 0.24, -0.04, -0.2, 0.4],
    [0, 0.32, -0.03, -0.15, 0],
    [-0.08, 0.3, -0.07, -0.3, -0.15],
    [0.08, 0.3, -0.07, -0.3, 0.15],
  ];
  for (const [lx, ly, lz, rx, rz] of locCoords) {
    const loc = new THREE.Mesh(locGeo, hairMat);
    loc.position.set(lx, ly, lz);
    loc.rotation.set(rx, 0, rz);
    headGroup.add(loc);
  }

  // Beard / Goatee Accent
  const goatee = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 14), hairMat);
  goatee.scale.set(0.95, 0.65, 0.72);
  goatee.position.set(0, -0.155, 0.145);
  headGroup.add(goatee);

  // Nose
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.08, 12), skinMat);
  nose.position.set(0, 0.01, 0.228);
  nose.rotation.x = 0.25;
  headGroup.add(nose);

  // Expressive Eyes + Blinking Lids
  const makeEye = (side: -1 | 1) => {
    const eyeGroup = new THREE.Group();
    eyeGroup.position.set(side * 0.085, 0.068, 0.196);
    headGroup.add(eyeGroup);

    const sclera = new THREE.Mesh(new THREE.SphereGeometry(0.036, 16, 14), scleraMat);
    sclera.scale.set(1.15, 0.82, 0.65);
    eyeGroup.add(sclera);

    const iris = new THREE.Mesh(new THREE.SphereGeometry(0.02, 14, 12), irisMat);
    iris.position.set(0, 0, 0.019);
    iris.scale.set(1, 1, 0.5);
    eyeGroup.add(iris);

    const glint = new THREE.Mesh(
      new THREE.SphereGeometry(0.006, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    glint.position.set(0.007, 0.007, 0.028);
    eyeGroup.add(glint);

    const lid = new THREE.Mesh(new THREE.SphereGeometry(0.041, 16, 12), skinMat);
    lid.scale.set(1.22, 0.06, 0.85);
    lid.position.set(0, 0.025, 0.005);
    eyeGroup.add(lid);
    return lid;
  };

  const leftEyeLid = makeEye(-1);
  const rightEyeLid = makeEye(1);

  // Expressive Eyebrows
  const browGeo = new THREE.CapsuleGeometry(0.011, 0.055, 6, 8);
  const leftBrow = new THREE.Mesh(browGeo, hairMat);
  leftBrow.rotation.z = Math.PI / 2 - 0.1;
  leftBrow.position.set(-0.085, 0.12, 0.205);
  headGroup.add(leftBrow);

  const rightBrow = new THREE.Mesh(browGeo, hairMat);
  rightBrow.rotation.z = Math.PI / 2 + 0.1;
  rightBrow.position.set(0.085, 0.12, 0.205);
  headGroup.add(rightBrow);

  // Translucent Neon-Rimmed DJ Shades (slightly transparent so eyes/blinks shine through!)
  const shadesGroup = new THREE.Group();
  shadesGroup.position.set(0, 0.068, 0.228);
  headGroup.add(shadesGroup);

  const lensMat = new THREE.MeshStandardMaterial({
    color: 0x101228,
    emissive: accentColor.clone().multiplyScalar(0.25),
    roughness: 0.1,
    metalness: 0.6,
    transparent: true,
    opacity: 0.42,
  });
  const frameMat = createAccentMat(0.85);

  for (const side of [-1, 1] as const) {
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.062, 0.012), lensMat);
    lens.position.set(side * 0.088, 0, 0);
    shadesGroup.add(lens);

    const rim = new THREE.Mesh(new THREE.BoxGeometry(0.118, 0.009, 0.015), frameMat);
    rim.position.set(side * 0.088, 0.032, 0);
    shadesGroup.add(rim);
  }
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.012, 0.014), frameMat);
  bridge.position.set(0, 0.015, 0);
  shadesGroup.add(bridge);

  // Articulated 3D Mouth (Cavity + Upper/Lower Lips + Subtle Audio EQ Glow)
  const mouthCavity = new THREE.Mesh(new THREE.SphereGeometry(0.048, 16, 12), cavityMat);
  mouthCavity.position.set(0, -0.075, 0.192);
  mouthCavity.scale.set(1.2, 0.2, 0.55);
  headGroup.add(mouthCavity);

  const upperLip = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.07, 6, 12), lipMat);
  upperLip.rotation.z = Math.PI / 2;
  upperLip.position.set(0, -0.06, 0.212);
  headGroup.add(upperLip);

  const lowerLip = new THREE.Mesh(new THREE.CapsuleGeometry(0.015, 0.064, 6, 12), lipMat);
  lowerLip.rotation.z = Math.PI / 2;
  lowerLip.position.set(0, -0.082, 0.21);
  headGroup.add(lowerLip);

  // Teeth / Vocal Energy Micro-Bars inside mouth glow faintly on shoutouts
  const voiceEqBars: THREE.Mesh[] = [];
  const barMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfef3c7,
    emissiveIntensity: 0.45,
    roughness: 0.2,
  });
  for (let i = -2; i <= 2; i++) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.014, 0.01), barMat);
    bar.position.set(i * 0.016, -0.068, 0.203);
    headGroup.add(bar);
    voiceEqBars.push(bar);
  }

  // Pro Studio DJ Headphones with Pulsing Neon LED Rings
  const headband = new THREE.Mesh(
    new THREE.TorusGeometry(0.275, 0.026, 14, 36, Math.PI * 1.08),
    darkMetalMat
  );
  headband.position.set(0, 0.04, -0.01);
  headband.rotation.z = -0.12;
  headGroup.add(headband);

  const headphoneRings: THREE.Mesh[] = [];
  for (const side of [-1, 1] as const) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.068, 24), darkMetalMat);
    cup.rotation.z = Math.PI / 2;
    cup.position.set(side * 0.258, 0.025, -0.01);
    headGroup.add(cup);

    const cushion = new THREE.Mesh(new THREE.TorusGeometry(0.082, 0.024, 12, 24), hairMat);
    cushion.rotation.y = Math.PI / 2;
    cushion.position.set(side * 0.228, 0.025, -0.01);
    headGroup.add(cushion);

    const ledRing = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.012, 12, 28), createAccentMat(1.4));
    ledRing.rotation.y = Math.PI / 2;
    ledRing.position.set(side * 0.294, 0.025, -0.01);
    headGroup.add(ledRing);
    headphoneRings.push(ledRing);
  }

  // Floating Wireless Hype Mic (rises closer when MC speaks!)
  const micGroup = new THREE.Group();
  micGroup.position.set(0.23, 1.15, 0.29);
  micGroup.rotation.set(-0.35, -0.25, 0.48);
  root.add(micGroup);

  const micHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.018, 0.24, 16), darkMetalMat);
  micGroup.add(micHandle);

  const micRing = new THREE.Mesh(new THREE.TorusGeometry(0.025, 0.006, 10, 20), createAccentMat(1.5));
  micRing.rotation.x = Math.PI / 2;
  micRing.position.set(0, 0.085, 0);
  micGroup.add(micRing);

  const micGrille = new THREE.Mesh(
    new THREE.SphereGeometry(0.044, 18, 16),
    new THREE.MeshStandardMaterial({
      color: 0xd1d5db,
      roughness: 0.32,
      metalness: 0.88,
    })
  );
  micGrille.position.set(0, 0.145, 0);
  micGroup.add(micGrille);

  return {
    root,
    headGroup,
    upperLip,
    lowerLip,
    mouthCavity,
    voiceEqBars,
    leftEyeLid,
    rightEyeLid,
    leftBrow,
    rightBrow,
    micGroup,
    headphoneRings,
    haloRing,
    accentMaterials,
  };
}

function collectGlbRig(sceneRoot: THREE.Object3D): CustomGlbRig {
  const aa: MorphBinding[] = [];
  const oh: MorphBinding[] = [];
  const ou: MorphBinding[] = [];
  const ee: MorphBinding[] = [];
  const jaw: MorphBinding[] = [];
  const blink: MorphBinding[] = [];
  const smile: MorphBinding[] = [];
  const browUp: MorphBinding[] = [];

  let headBone: THREE.Object3D | null = null;
  let neckBone: THREE.Object3D | null = null;
  let spineBone: THREE.Object3D | null = null;
  let leftArmBone: THREE.Object3D | null = null;
  let rightArmBone: THREE.Object3D | null = null;
  let leftForeArmBone: THREE.Object3D | null = null;
  let rightForeArmBone: THREE.Object3D | null = null;

  sceneRoot.traverse((obj) => {
    const name = (obj.name || '').toLowerCase();
    if (!headBone && /(^|[:_])head$/i.test(obj.name)) headBone = obj;
    if (!neckBone && /(^|[:_])neck$/i.test(obj.name)) neckBone = obj;
    if (!spineBone && /(^|[:_])spine2?$/i.test(obj.name)) spineBone = obj;
    if (!leftArmBone && /leftupperarm|leftarm|upperarm_l|arm_l/i.test(name) && !/fore/i.test(name)) {
      leftArmBone = obj;
    }
    if (!rightArmBone && /rightupperarm|rightarm|upperarm_r|arm_r/i.test(name) && !/fore/i.test(name)) {
      rightArmBone = obj;
    }
    if (!leftForeArmBone && /leftlowerarm|leftforearm|forearm_l/i.test(name)) {
      leftForeArmBone = obj;
    }
    if (!rightForeArmBone && /rightlowerarm|rightforearm|forearm_r/i.test(name)) {
      rightForeArmBone = obj;
    }

    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary || !mesh.morphTargetInfluences) return;

    for (const [key, idx] of Object.entries(mesh.morphTargetDictionary)) {
      const k = key.toLowerCase();
      if (k === 'viseme_aa' || k === 'vrc.v_aa' || k === 'aa' || k === 'fcl_mth_a' || k === 'mouthopen') {
        aa.push({ mesh, index: idx });
      } else if (k === 'jawopen' || k === 'mouth_open' || k === 'jaw_open') {
        jaw.push({ mesh, index: idx });
      } else if (k === 'viseme_o' || k === 'vrc.v_oh' || k === 'oh' || k === 'fcl_mth_o' || k === 'mouthfunnel') {
        oh.push({ mesh, index: idx });
      } else if (k === 'viseme_u' || k === 'vrc.v_ou' || k === 'ou' || k === 'fcl_mth_u' || k === 'mouthpucker') {
        ou.push({ mesh, index: idx });
      } else if (
        k === 'viseme_e' ||
        k === 'viseme_i' ||
        k === 'vrc.v_ee' ||
        k === 'vrc.v_ih' ||
        k === 'ee' ||
        k === 'ih' ||
        k === 'fcl_mth_e' ||
        k === 'fcl_mth_i' ||
        k === 'mouthstretchleft' ||
        k === 'mouthstretchright'
      ) {
        ee.push({ mesh, index: idx });
      } else if (
        k === 'eyeblinkleft' ||
        k === 'eyeblinkright' ||
        k === 'eyesclosed' ||
        k === 'blink' ||
        k === 'fcl_eye_close'
      ) {
        blink.push({ mesh, index: idx });
      } else if (
        k === 'mouthsmileleft' ||
        k === 'mouthsmileright' ||
        k === 'mouthsmile' ||
        k === 'happy' ||
        k === 'fcl_all_joy'
      ) {
        smile.push({ mesh, index: idx });
      } else if (k === 'browinnerup' || k === 'browouterupleft' || k === 'browouterupright') {
        browUp.push({ mesh, index: idx });
      }
    }
  });

  // Relax arms naturally downward if avatar loaded in a T-pose (Ready Player Me / Mixamo)
  if (leftArmBone) {
    (leftArmBone as THREE.Object3D).rotation.z = Math.max(-1.25, Math.min(1.25, (leftArmBone as THREE.Object3D).rotation.z + 1.05));
    (leftArmBone as THREE.Object3D).rotation.x += 0.12;
  }
  if (rightArmBone) {
    (rightArmBone as THREE.Object3D).rotation.z = Math.max(-1.25, Math.min(1.25, (rightArmBone as THREE.Object3D).rotation.z - 1.05));
    (rightArmBone as THREE.Object3D).rotation.x += 0.12;
  }
  if (leftForeArmBone) {
    (leftForeArmBone as THREE.Object3D).rotation.x -= 0.18;
  }
  if (rightForeArmBone) {
    (rightForeArmBone as THREE.Object3D).rotation.x -= 0.18;
  }

  const hasLipSync = aa.length + jaw.length + oh.length + ou.length + ee.length > 0;

  return {
    root: sceneRoot,
    headBone,
    neckBone,
    spineBone,
    headBaseRot: headBone ? (headBone as THREE.Object3D).rotation.clone() : new THREE.Euler(),
    spineBaseRot: spineBone ? (spineBone as THREE.Object3D).rotation.clone() : new THREE.Euler(),
    aa,
    oh,
    ou,
    ee,
    jaw,
    blink,
    smile,
    browUp,
    hasLipSync,
  };
}

function setMorphGroup(bindings: MorphBinding[], weight: number): void {
  const clamped = Math.max(0, Math.min(1, weight));
  for (const { mesh, index } of bindings) {
    if (mesh.morphTargetInfluences && index < mesh.morphTargetInfluences.length) {
      mesh.morphTargetInfluences[index] = clamped;
    }
  }
}

function frameAvatarCamera(
  camera: THREE.PerspectiveCamera,
  modelRoot: THREE.Object3D,
  headBone: THREE.Object3D | null,
  framing: AIMCAvatarConfig['framing']
): void {
  modelRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(modelRoot);
  if (box.isEmpty()) {
    camera.position.set(0, 1.48, 1.35);
    camera.lookAt(0, 1.44, 0);
    return;
  }

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  // Normalize scale so any custom GLB/VRM (whether cm or meters) stands ~1.72m tall at origin
  const height = Math.max(0.05, size.y);
  const scaleFactor = 1.72 / height;
  if (Math.abs(scaleFactor - 1) > 0.08) {
    modelRoot.scale.multiplyScalar(scaleFactor);
    modelRoot.updateMatrixWorld(true);
    box.setFromObject(modelRoot);
    box.getSize(size);
    box.getCenter(center);
  }

  // Center horizontally and rest bottom at y = 0
  modelRoot.position.x -= center.x;
  modelRoot.position.z -= center.z;
  modelRoot.position.y -= box.min.y;
  modelRoot.updateMatrixWorld(true);

  let headY = size.y * 0.8;
  if (headBone) {
    const headPos = new THREE.Vector3();
    headBone.getWorldPosition(headPos);
    if (Number.isFinite(headPos.y) && headPos.y > 0.1) {
      headY = headPos.y;
    }
  }

  // Adaptive head-span scaling so BOTH realistic human proportions and larger stylized/chibi heads frame cleanly
  const headTopSpan = Math.max(0.22, Math.min(0.68, box.max.y - headY));
  const focusY = headY + headTopSpan * 0.42;
  const scaleD = Math.max(1.0, headTopSpan / 0.28);

  if (framing === 'closeup') {
    camera.position.set(0, focusY, 0.72 * scaleD);
    camera.lookAt(0, focusY - 0.02, 0);
  } else if (framing === 'upper') {
    camera.position.set(0, focusY - 0.14 * scaleD, 1.48 * scaleD);
    camera.lookAt(0, focusY - 0.18 * scaleD, 0);
  } else {
    // 'bust' (default)
    camera.position.set(0, focusY - 0.05 * scaleD, 1.08 * scaleD);
    camera.lookAt(0, focusY - 0.08 * scaleD, 0);
  }
}

const AIMCAvatar3D: React.FC<AIMCAvatar3DProps> = ({
  config,
  fileVersion = 0,
  isSpeaking,
  isGenerating = false,
  isMusicPlaying = false,
  currentEventType = null,
  currentLine = '',
  mcName = 'MC Tino',
  getMouthTelemetry,
  externalTelemetryRef,
  className = '',
  compact = false,
  showStatusOverlay = true,
  allowBackgroundRender = false,
  onModelStatusChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [modelStatus, setModelStatus] = useState<AvatarModelStatus>({
    loading: false,
    error: null,
    label: 'Built-in 3D Zim MC',
    hasLipSyncMorphs: true,
  });

  // Live animation refs so WebGL runs cleanly at 60fps without restarting the renderer on state changes
  const configRef = useRef(config);
  const isSpeakingRef = useRef(isSpeaking);
  const isGeneratingRef = useRef(isGenerating);
  const isMusicPlayingRef = useRef(isMusicPlaying);
  const eventTypeRef = useRef(currentEventType);
  const getMouthTelemetryRef = useRef(getMouthTelemetry);
  const onModelStatusChangeRef = useRef(onModelStatusChange);
  const allowBackgroundRenderRef = useRef(allowBackgroundRender);
  const compactRef = useRef(compact);

  configRef.current = config;
  isSpeakingRef.current = isSpeaking;
  isGeneratingRef.current = isGenerating;
  isMusicPlayingRef.current = isMusicPlaying;
  eventTypeRef.current = currentEventType;
  getMouthTelemetryRef.current = getMouthTelemetry;
  onModelStatusChangeRef.current = onModelStatusChange;
  allowBackgroundRenderRef.current = allowBackgroundRender;
  compactRef.current = compact;

  // Scene & active avatar refs
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const rimLightRef = useRef<THREE.PointLight | null>(null);
  const particlesRef = useRef<THREE.Points | null>(null);
  const avatarContainerRef = useRef<THREE.Group | null>(null);

  const activeBuiltinRef = useRef<BuiltinAvatarRig | null>(null);
  const activePhotoRef = useRef<TalkingPhotoRig | null>(null);
  const activeVrmRef = useRef<VRM | null>(null);
  const activeGlbRef = useRef<CustomGlbRig | null>(null);
  const activeHeadBoneRef = useRef<THREE.Object3D | null>(null);
  const activeModelRootRef = useRef<THREE.Object3D | null>(null);

  const updateStatus = (next: AvatarModelStatus) => {
    setModelStatus(next);
    onModelStatusChangeRef.current?.(next);
  };

  // 1. Initialize persistent WebGLRenderer + Scene + 60fps Animation Loop once on mount
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const width = Math.max(120, container.clientWidth);
    const height = Math.max(120, container.clientHeight);
    const camera = new THREE.PerspectiveCamera(32, width / height, 0.05, 50);
    camera.position.set(0, 1.46, 1.08);
    camera.lookAt(0, 1.42, 0);
    cameraRef.current = camera;

    // Low-power GPU preference keeps dual-GPU laptops cool on the integrated GPU,
    // disables unnecessary stencil buffer, and caps Retina pixel ratio to slash GPU fill-rate by ~65%.
    const renderer = new THREE.WebGLRenderer({
      antialias: !compactRef.current,
      alpha: true,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    });
    const maxPixelRatio = compactRef.current ? 1.25 : 1.5;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Three-point DJ Booth Studio Lighting
    const hemiLight = new THREE.HemisphereLight(0xf5e8ff, 0x1e1b4b, 1.15);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, 1.85);
    keyLight.position.set(1.6, 2.5, 2.4);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x67e8f9, 0.85);
    fillLight.position.set(-2.1, 1.6, 1.4);
    scene.add(fillLight);

    const rimLight = new THREE.PointLight(new THREE.Color(configRef.current.accentColor || '#f59e0b'), 3.2, 8);
    rimLight.position.set(0, 1.85, -1.1);
    scene.add(rimLight);
    rimLightRef.current = rimLight;

    // Subtle floating club light motes (hidden in chroma-key backdrops!)
    const particleCount = 24;
    const positions = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 2.8;
      positions[i * 3 + 1] = 0.6 + Math.random() * 1.9;
      positions[i * 3 + 2] = -1.6 - Math.random() * 1.5;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const pMat = new THREE.PointsMaterial({
      color: new THREE.Color(configRef.current.accentColor || '#f59e0b'),
      size: 0.032,
      transparent: true,
      opacity: 0.55,
    });
    const particles = new THREE.Points(pGeo, pMat);
    scene.add(particles);
    particlesRef.current = particles;

    const avatarGroup = new THREE.Group();
    scene.add(avatarGroup);
    avatarContainerRef.current = avatarGroup;

    // ResizeObserver keeps aspect ratio razor sharp inside any modal, floating dock, or pop-out window
    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(80, Math.floor(entry.contentRect.width));
        const h = Math.max(80, Math.floor(entry.contentRect.height));
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h, false);
      }
    });
    resizeObserver.observe(container);

    // Thermal-friendly Adaptive FPS Lip-Sync Loop:
    // - 30fps while MC speaks (smooth lip-sync, 50-75% less GPU work than 60/120fps)
    // - 15fps when idle with music playing (gentle beat bob & blinks)
    // -  8fps when completely idle & silent (near-zero GPU heat)
    // -  0fps (paused) when window is hidden (unless allowBackgroundRender is true for OBS pop-out)
    let rafId = 0;
    let disposed = false;
    let lastRenderTime = 0;
    let elapsed = 0;
    let smoothAa = 0;
    let smoothOh = 0;
    let smoothOu = 0;
    let smoothEe = 0;
    let smoothEnergy = 0;
    let smoothSmile = 0.15;
    let smoothSurprised = 0;
    let blinkTimer = 2.6;
    let blinkProgress = -1;

    const animate = (now: number) => {
      if (disposed) return;

      if (document.hidden && !allowBackgroundRenderRef.current) {
        rafId = 0;
        return;
      }

      rafId = requestAnimationFrame(animate);

      // Peek whether MC is actively speaking to pick adaptive frame interval
      const localTel = getMouthTelemetryRef.current?.();
      const rawTel: LiveMouthTelemetry =
        localTel && localTel.active
          ? localTel
          : externalTelemetryRef?.current?.active
            ? externalTelemetryRef.current
            : { rms: 0, low: 0, mid: 0, high: 0, active: false };

      const speakingNow = isSpeakingRef.current || rawTel.active;
      const targetFrameMs =
        speakingNow || isGeneratingRef.current
          ? 33 // ~30fps crisp lip-sync
          : isMusicPlayingRef.current
            ? 66 // ~15fps beat head-bob
            : 125; // ~8fps ultra-cool idle

      if (lastRenderTime > 0 && now - lastRenderTime < targetFrameMs - 2) {
        return;
      }

      const rawDt = lastRenderTime > 0 ? (now - lastRenderTime) / 1000 : 0.033;
      lastRenderTime = now;
      const dt = Math.min(0.15, Math.max(0.008, rawDt));
      elapsed += dt;
      const cfg = configRef.current;
      const sensitivity = Math.max(0.5, Math.min(2, (cfg.lipSyncSensitivity || 115) / 100));

      let targetAa = 0;
      let targetOh = 0;
      let targetOu = 0;
      let targetEe = 0;
      let targetEnergy = 0;

      if (rawTel.active) {
        const energy = Math.min(1, rawTel.rms * sensitivity);
        const low = Math.min(1, rawTel.low * sensitivity);
        const mid = Math.min(1, rawTel.mid * sensitivity);
        const high = Math.min(1, rawTel.high * sensitivity);

        targetEnergy = energy;
        targetAa = Math.min(1, (mid * 0.78 + energy * 0.65) * 1.15);
        targetOh = Math.min(1, Math.max(0, low - mid * 0.25) * 1.15);
        targetOu = Math.min(1, Math.max(0, low * 0.75 - high * 0.45));
        targetEe = Math.min(1, Math.max(0, high * 1.1 - low * 0.25));
      } else if (speakingNow) {
        // Synthetic natural speech cadence for offline browser SpeechSynthesis fallback
        const syll = 0.5 + 0.5 * Math.sin(elapsed * 15.5) * Math.cos(elapsed * 6.3);
        const wave2 = 0.5 + 0.5 * Math.sin(elapsed * 11.2 + 1.4);
        const env = Math.max(0, syll * 0.85 * sensitivity);
        targetEnergy = Math.min(1, env);
        targetAa = Math.min(1, env * 0.9);
        targetOh = Math.min(1, env * wave2 * 0.65);
        targetOu = Math.min(1, env * (1 - wave2) * 0.45);
        targetEe = Math.min(1, env * (0.4 + 0.6 * Math.abs(Math.sin(elapsed * 9.1))) * 0.55);
      }

      const lerpUp = 1 - Math.exp(-26 * dt);
      const lerpDown = 1 - Math.exp(-15 * dt);
      smoothAa += (targetAa - smoothAa) * (targetAa > smoothAa ? lerpUp : lerpDown);
      smoothOh += (targetOh - smoothOh) * (targetOh > smoothOh ? lerpUp : lerpDown);
      smoothOu += (targetOu - smoothOu) * (targetOu > smoothOu ? lerpUp : lerpDown);
      smoothEe += (targetEe - smoothEe) * (targetEe > smoothEe ? lerpUp : lerpDown);
      smoothEnergy += (targetEnergy - smoothEnergy) * (targetEnergy > smoothEnergy ? lerpUp : lerpDown);

      // Event-driven facial expression mood
      const ev = eventTypeRef.current;
      const isHypeEvent =
        ev === 'gift' || ev === 'ai_song_ready' || ev === 'ai_song_cooking' || ev === 'hype';
      const isWarmEvent = ev === 'join' || ev === 'follow' || ev === 'share' || ev === 'song_queued';
      const goalSmile = isHypeEvent ? 0.85 : isWarmEvent ? 0.55 : speakingNow ? 0.35 : 0.16;
      const goalSurprised = isHypeEvent ? 0.45 : isGeneratingRef.current ? 0.22 : 0;

      smoothSmile += (goalSmile - smoothSmile) * (1 - Math.exp(-6 * dt));
      smoothSurprised += (goalSurprised - smoothSurprised) * (1 - Math.exp(-6 * dt));

      // Natural involuntary eye blinks every 2.8s - 5.2s
      blinkTimer -= dt;
      if (blinkTimer <= 0 && blinkProgress < 0) {
        blinkProgress = 0;
        blinkTimer = 2.6 + Math.random() * 2.8;
      }
      let blinkWeight = 0;
      if (blinkProgress >= 0) {
        blinkProgress += dt * 7.5;
        if (blinkProgress >= 1) {
          blinkProgress = -1;
        } else {
          blinkWeight = Math.sin(blinkProgress * Math.PI);
        }
      }

      // Beat & speaking head motion
      const bobScale = (cfg.headBobIntensity ?? 65) / 100;
      const beatFreq = isMusicPlayingRef.current ? 6.4 : 2.1;
      const headPitch =
        Math.sin(elapsed * beatFreq) * 0.045 * bobScale +
        (speakingNow ? Math.sin(elapsed * 8.5) * 0.04 * (0.3 + smoothEnergy) : 0) -
        (isHypeEvent ? 0.04 : 0);
      const headYaw =
        Math.sin(elapsed * 1.15) * 0.075 * (0.4 + bobScale * 0.6) +
        (speakingNow ? Math.cos(elapsed * 3.7) * 0.055 : 0);
      const headRoll = Math.sin(elapsed * (beatFreq * 0.5)) * 0.038 * bobScale;

      // Update reactive rim light & subtle particles
      if (rimLightRef.current) {
        rimLightRef.current.intensity = 2.6 + smoothEnergy * 3.8 + (isHypeEvent ? 1.8 : 0);
      }
      if (particlesRef.current) {
        particlesRef.current.visible = cfg.backdrop === 'club';
        particlesRef.current.rotation.y = elapsed * 0.08;
      }

      // --- Apply animation to active 3D Avatar ---
      const photoRig = activePhotoRef.current;
      if (photoRig) {
        const u = photoRig.material.uniforms;
        u.uMouthOpen.value = Math.min(1, smoothAa * 0.92 + smoothOh * 0.62);
        u.uMouthRound.value = Math.min(1, smoothOh * 0.8 + smoothOu * 0.9);
        u.uMouthWide.value = Math.min(1, smoothEe);
        u.uSmile.value = smoothSmile;
        u.uBlink.value = blinkWeight;
        u.uSpeakEnergy.value = smoothEnergy;
        u.uTime.value = elapsed;
        u.uClubGlow.value = cfg.backdrop === 'club' ? 1.0 : 0.0;

        // Subtle 3D portrait parallax head tilt, turn & beat bounce!
        photoRig.root.rotation.set(
          headPitch * 0.72,
          headYaw * 0.95,
          headRoll * 0.55
        );
        photoRig.root.position.y = Math.sin(elapsed * beatFreq) * 0.016 * bobScale;
        const pulseScale = 1 + smoothEnergy * 0.018;
        photoRig.root.scale.setScalar(pulseScale);
      }

      const builtin = activeBuiltinRef.current;
      if (builtin) {
        builtin.haloRing.visible = cfg.backdrop === 'club';
        const haloScale = 1 + smoothEnergy * 0.14 + (isMusicPlayingRef.current ? Math.sin(elapsed * 6.4) * 0.025 : 0);
        builtin.haloRing.scale.setScalar(haloScale);
        builtin.haloRing.rotation.z = elapsed * 0.35;

        builtin.headGroup.rotation.set(headPitch, headYaw, headRoll);
        builtin.headGroup.position.y = 1.48 + Math.sin(elapsed * beatFreq) * 0.012 * bobScale;

        // Articulated 3D Lips + Jaw Cavity
        const mouthOpen = Math.min(1, smoothAa * 0.85 + smoothOh * 0.55);
        const mouthWide = 1 + smoothEe * 0.25 + smoothSmile * 0.18 - smoothOu * 0.24;
        builtin.upperLip.position.y = -0.06 + mouthOpen * 0.012;
        builtin.lowerLip.position.y = -0.082 - mouthOpen * 0.045;
        builtin.upperLip.scale.set(mouthWide, 1, 1);
        builtin.lowerLip.scale.set(mouthWide * (1 - smoothOh * 0.12), 1, 1);
        builtin.mouthCavity.scale.set(1.15 * mouthWide, 0.16 + mouthOpen * 1.15, 0.55);
        builtin.mouthCavity.position.y = -0.072 - mouthOpen * 0.018;

        // Vocal micro-equalizer glow inside mouth
        builtin.voiceEqBars.forEach((bar, idx) => {
          const factor = idx === 2 ? smoothAa : idx === 1 || idx === 3 ? smoothOh : smoothEe;
          bar.scale.y = Math.max(0.15, 0.2 + factor * 1.9);
          bar.visible = mouthOpen > 0.08;
        });

        // Blinking lids & expressive eyebrows
        const lidHeight = 0.06 + blinkWeight * 0.92;
        builtin.leftEyeLid.scale.y = lidHeight;
        builtin.rightEyeLid.scale.y = lidHeight;
        builtin.leftEyeLid.position.y = 0.025 - blinkWeight * 0.022;
        builtin.rightEyeLid.position.y = 0.025 - blinkWeight * 0.022;

        const browLift = smoothSurprised * 0.025 + smoothEnergy * 0.012;
        builtin.leftBrow.position.y = 0.12 + browLift;
        builtin.rightBrow.position.y = 0.12 + browLift;

        // Wireless MC Mic rises naturally toward mouth while speaking!
        const targetMicY = speakingNow ? 1.24 + smoothEnergy * 0.035 : 1.14 + Math.sin(elapsed * 2.2) * 0.015;
        const targetMicZ = speakingNow ? 0.31 : 0.28;
        builtin.micGroup.position.y += (targetMicY - builtin.micGroup.position.y) * (1 - Math.exp(-8 * dt));
        builtin.micGroup.position.z += (targetMicZ - builtin.micGroup.position.z) * (1 - Math.exp(-8 * dt));

        // Pulse headphone neon emissive with voice
        for (const mat of builtin.accentMaterials) {
          mat.emissiveIntensity = 0.95 + smoothEnergy * 1.65 + (isHypeEvent ? 0.7 : 0);
        }
      }

      const vrm = activeVrmRef.current;
      if (vrm) {
        if (vrm.expressionManager) {
          vrm.expressionManager.setValue('aa', smoothAa);
          vrm.expressionManager.setValue('oh', smoothOh);
          vrm.expressionManager.setValue('ou', smoothOu);
          vrm.expressionManager.setValue('ee', smoothEe);
          vrm.expressionManager.setValue('ih', smoothEe * 0.65);
          vrm.expressionManager.setValue('blink', blinkWeight);
          vrm.expressionManager.setValue('happy', smoothSmile * (1 - smoothAa * 0.35));
          vrm.expressionManager.setValue('surprised', smoothSurprised);
        }
        const vrmHead = vrm.humanoid?.getNormalizedBoneNode('head');
        if (vrmHead) {
          vrmHead.rotation.set(headPitch, headYaw, headRoll);
        }
        const vrmSpine = vrm.humanoid?.getNormalizedBoneNode('spine');
        if (vrmSpine) {
          vrmSpine.rotation.set(
            Math.sin(elapsed * 1.8) * 0.02,
            Math.sin(elapsed * 0.85) * 0.03 * bobScale,
            Math.sin(elapsed * beatFreq * 0.5) * 0.02 * bobScale
          );
        }
        vrm.update(Math.min(dt, 0.05));
      }

      const glbRig = activeGlbRef.current;
      if (glbRig) {
        setMorphGroup(glbRig.aa, smoothAa);
        setMorphGroup(glbRig.jaw, Math.min(1, smoothAa * 0.72 + smoothOh * 0.45));
        setMorphGroup(glbRig.oh, smoothOh);
        setMorphGroup(glbRig.ou, smoothOu);
        setMorphGroup(glbRig.ee, smoothEe);
        setMorphGroup(glbRig.blink, blinkWeight);
        setMorphGroup(glbRig.smile, smoothSmile * (1 - smoothAa * 0.3));
        setMorphGroup(glbRig.browUp, smoothSurprised + smoothEnergy * 0.15);

        if (glbRig.headBone) {
          glbRig.headBone.rotation.set(
            glbRig.headBaseRot.x + headPitch,
            glbRig.headBaseRot.y + headYaw,
            glbRig.headBaseRot.z + headRoll
          );
        } else {
          // Fallback gentle motion if static GLB has no named head bone
          glbRig.root.rotation.y = headYaw * 0.6;
          glbRig.root.rotation.x = headPitch * 0.4;
        }
        if (glbRig.spineBone) {
          glbRig.spineBone.rotation.set(
            glbRig.spineBaseRot.x + Math.sin(elapsed * 1.7) * 0.02,
            glbRig.spineBaseRot.y + Math.sin(elapsed * 0.9) * 0.025 * bobScale,
            glbRig.spineBaseRot.z + headRoll * 0.4
          );
        }
      }

      renderer.render(scene, camera);
    };

    const handleVisibilityChange = () => {
      if (disposed) return;
      if (document.hidden && !allowBackgroundRenderRef.current) {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else if (!rafId) {
        lastRenderTime = 0;
        rafId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (!document.hidden || allowBackgroundRenderRef.current) {
      rafId = requestAnimationFrame(animate);
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      resizeObserver.disconnect();
      if (activeVrmRef.current) {
        disposeObject3D(activeVrmRef.current.scene);
        VRMUtils.deepDispose(activeVrmRef.current.scene);
        activeVrmRef.current = null;
      }
      if (activeGlbRef.current) {
        disposeObject3D(activeGlbRef.current.root);
        activeGlbRef.current = null;
      }
      if (activeBuiltinRef.current) {
        disposeObject3D(activeBuiltinRef.current.root);
        activeBuiltinRef.current = null;
      }
      if (activePhotoRef.current) {
        activePhotoRef.current.texture.dispose();
        disposeObject3D(activePhotoRef.current.root);
        activePhotoRef.current = null;
      }
      pGeo.dispose();
      pMat.dispose();
      scene.clear();
      THREE.Cache.clear();

      // Immediately release GPU framebuffers, shaders & textures back to the OS
      renderer.renderLists.dispose();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // ignore if context was already lost
      }
      const canvasEl = renderer.domElement;
      canvasEl.width = 0;
      canvasEl.height = 0;
      if (canvasEl.parentNode === container) {
        container.removeChild(canvasEl);
      }
      sceneRef.current = null;
      cameraRef.current = null;
      rendererRef.current = null;
      rimLightRef.current = null;
      particlesRef.current = null;
      avatarContainerRef.current = null;
      activeHeadBoneRef.current = null;
      activeModelRootRef.current = null;
    };
  }, [externalTelemetryRef]);

  // 2. Reactively update backdrop clear color, accent color & camera framing without reloading model
  useEffect(() => {
    const renderer = rendererRef.current;
    const camera = cameraRef.current;
    if (renderer) {
      if (config.backdrop === 'green') {
        renderer.setClearColor(0x00ff00, 1);
      } else if (config.backdrop === 'blue') {
        renderer.setClearColor(0x0000ff, 1);
      } else if (config.backdrop === 'dark') {
        renderer.setClearColor(0x0f1024, 1);
      } else {
        // 'club' or 'transparent' lets CSS gradient or transparent OBS background show through
        renderer.setClearColor(0x000000, 0);
      }
    }

    const accent = new THREE.Color(config.accentColor || '#f59e0b');
    if (rimLightRef.current) {
      rimLightRef.current.color.copy(accent);
    }
    if (particlesRef.current) {
      (particlesRef.current.material as THREE.PointsMaterial).color.copy(accent);
    }
    if (activeBuiltinRef.current) {
      for (const mat of activeBuiltinRef.current.accentMaterials) {
        mat.color.copy(accent);
        mat.emissive.copy(accent);
      }
    }
    if (activePhotoRef.current) {
      activePhotoRef.current.material.uniforms.uAccentColor.value.copy(accent);
      activePhotoRef.current.material.uniforms.uClubGlow.value = config.backdrop === 'club' ? 1.0 : 0.0;
    }

    if (camera && activePhotoRef.current) {
      framePhotoCamera(camera, activePhotoRef.current, config.framing);
    } else if (camera && activeModelRootRef.current) {
      frameAvatarCamera(camera, activeModelRootRef.current, activeHeadBoneRef.current, config.framing);
    }
  }, [config.backdrop, config.accentColor, config.framing]);

  // 3. Load / Swap the 3D Avatar Model (Built-in DJ MC, uploaded .glb/.vrm from IndexedDB, or URL)
  useEffect(() => {
    const avatarGroup = avatarContainerRef.current;
    const camera = cameraRef.current;
    if (!avatarGroup || !camera) return;

    let cancelled = false;
    let tempBlobUrl: string | null = null;

    const clearCurrentModel = () => {
      if (activeVrmRef.current) {
        avatarGroup.remove(activeVrmRef.current.scene);
        disposeObject3D(activeVrmRef.current.scene);
        VRMUtils.deepDispose(activeVrmRef.current.scene);
        activeVrmRef.current = null;
      }
      if (activeGlbRef.current) {
        avatarGroup.remove(activeGlbRef.current.root);
        disposeObject3D(activeGlbRef.current.root);
        activeGlbRef.current = null;
      }
      if (activeBuiltinRef.current) {
        avatarGroup.remove(activeBuiltinRef.current.root);
        disposeObject3D(activeBuiltinRef.current.root);
        activeBuiltinRef.current = null;
      }
      if (activePhotoRef.current) {
        avatarGroup.remove(activePhotoRef.current.root);
        activePhotoRef.current.texture.dispose();
        disposeObject3D(activePhotoRef.current.root);
        activePhotoRef.current = null;
      }
      activeHeadBoneRef.current = null;
      activeModelRootRef.current = null;
    };

    const mountBuiltin = (errorNote: string | null = null) => {
      clearCurrentModel();
      const rig = buildBuiltinDJAvatar(configRef.current.accentColor);
      avatarGroup.add(rig.root);
      activeBuiltinRef.current = rig;
      activeHeadBoneRef.current = rig.headGroup;
      activeModelRootRef.current = rig.root;
      frameAvatarCamera(camera, rig.root, rig.headGroup, configRef.current.framing);
      updateStatus({
        loading: false,
        error: errorNote,
        label: 'Built-in 3D Zim MC',
        hasLipSyncMorphs: true,
      });
    };

    const loadExternalModel = async () => {
      if (config.sourceType === 'builtin') {
        mountBuiltin(null);
        return;
      }

      if (config.sourceType === 'photo') {
        updateStatus({
          loading: true,
          error: null,
          label: config.customPhotoName || 'Custom Photo Avatar',
          hasLipSyncMorphs: true,
        });
        try {
          const record = await loadCustomAvatarPhoto();
          if (cancelled) return;
          if (!record?.blob) {
            mountBuiltin(null);
            return;
          }
          const { texture, width, height } = await loadPhotoTexture(record.blob);
          if (cancelled) {
            texture.dispose();
            return;
          }
          clearCurrentModel();
          const photoRig = buildTalkingPhotoRig(
            texture,
            record.faceRig,
            width,
            height,
            configRef.current.accentColor,
            configRef.current.backdrop === 'club'
          );
          avatarGroup.add(photoRig.root);
          activePhotoRef.current = photoRig;
          activeModelRootRef.current = photoRig.root;
          framePhotoCamera(camera, photoRig, configRef.current.framing);

          updateStatus({
            loading: false,
            error: null,
            label: record.fileName || config.customPhotoName || 'Your Photo Avatar',
            hasLipSyncMorphs: Boolean(record.faceRig?.detected),
          });
        } catch (err) {
          if (cancelled) return;
          const msg = err instanceof Error ? err.message : 'Failed to load uploaded photo.';
          mountBuiltin(`Could not load photo (${msg.slice(0, 80)}) — showing built-in 3D MC.`);
        }
        return;
      }

      const presetMatch =
        config.sourceType === 'preset'
          ? STARTER_VRM_AVATARS.find((p) => p.id === config.presetId) || STARTER_VRM_AVATARS[0]
          : null;

      updateStatus({
        loading: true,
        error: null,
        label: presetMatch
          ? `${presetMatch.name} — ${presetMatch.role}`
          : config.sourceType === 'file'
            ? config.customFileName || 'Custom 3D Avatar'
            : 'Loading 3D Avatar...',
        hasLipSyncMorphs: true,
      });

      try {
        let modelUrl = '';
        let displayLabel = 'Custom 3D Avatar';

        if (presetMatch) {
          modelUrl = resolvePublicAssetUrl(presetMatch.modelPath);
          displayLabel = `${presetMatch.name} (${presetMatch.role})`;
        } else if (config.sourceType === 'file') {
          const record = await loadCustomAvatarBlob();
          if (cancelled) return;
          if (!record?.blob) {
            mountBuiltin('No saved .glb / .vrm file found — using built-in 3D MC.');
            return;
          }
          tempBlobUrl = URL.createObjectURL(record.blob);
          modelUrl = tempBlobUrl;
          displayLabel = record.fileName || config.customFileName || 'Custom 3D Avatar';
        } else {
          modelUrl = normalizeAvatarModelUrl(config.customUrl);
          if (!modelUrl) {
            mountBuiltin(null);
            return;
          }
          displayLabel = 'Custom 3D URL Avatar';
        }

        const loader = new GLTFLoader();
        loader.setCrossOrigin('anonymous');
        loader.register((parser) => new VRMLoaderPlugin(parser));

        const gltf = await loader.loadAsync(modelUrl);
        if (cancelled) {
          if (gltf.userData.vrm) {
            VRMUtils.deepDispose((gltf.userData.vrm as VRM).scene);
          } else {
            disposeObject3D(gltf.scene);
          }
          return;
        }

        clearCurrentModel();

        const loadedVrm = gltf.userData.vrm as VRM | undefined;
        if (loadedVrm) {
          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.rotateVRM0(loadedVrm);

          // Relax arms down naturally from T-pose into a confident DJ MC stance
          const leftUpper = loadedVrm.humanoid?.getNormalizedBoneNode('leftUpperArm');
          const rightUpper = loadedVrm.humanoid?.getNormalizedBoneNode('rightUpperArm');
          const leftLower = loadedVrm.humanoid?.getNormalizedBoneNode('leftLowerArm');
          const rightLower = loadedVrm.humanoid?.getNormalizedBoneNode('rightLowerArm');
          if (leftUpper) {
            leftUpper.rotation.z = 1.12;
            leftUpper.rotation.x = 0.1;
          }
          if (rightUpper) {
            rightUpper.rotation.z = -1.12;
            rightUpper.rotation.x = 0.1;
          }
          if (leftLower) leftLower.rotation.y = 0.2;
          if (rightLower) rightLower.rotation.y = -0.2;

          loadedVrm.update(0.016);
          avatarGroup.add(loadedVrm.scene);
          activeVrmRef.current = loadedVrm;
          const vrmHead = loadedVrm.humanoid?.getNormalizedBoneNode('head') || null;
          activeHeadBoneRef.current = vrmHead;
          activeModelRootRef.current = loadedVrm.scene;
          frameAvatarCamera(camera, loadedVrm.scene, vrmHead, configRef.current.framing);

          const hasVrmMouth = Boolean(
            loadedVrm.expressionManager?.getExpression('aa') ||
              loadedVrm.expressionManager?.getExpression('oh')
          );
          updateStatus({
            loading: false,
            error: null,
            label: `${displayLabel} (VRM)`,
            hasLipSyncMorphs: hasVrmMouth,
          });
          return;
        }

        // Standard .glb / Ready Player Me / Avaturn / Mixamo model
        const rig = collectGlbRig(gltf.scene);
        avatarGroup.add(rig.root);
        activeGlbRef.current = rig;
        activeHeadBoneRef.current = rig.headBone;
        activeModelRootRef.current = rig.root;
        frameAvatarCamera(camera, rig.root, rig.headBone, configRef.current.framing);

        updateStatus({
          loading: false,
          error: null,
          label: `${displayLabel} (GLB)`,
          hasLipSyncMorphs: rig.hasLipSync,
        });
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Failed to load 3D avatar model.';
        console.warn('[AIMCAvatar3D] Falling back to built-in 3D MC:', msg);
        mountBuiltin(`Could not load custom 3D model (${msg.slice(0, 90)}) — showing built-in 3D MC.`);
      } finally {
        if (tempBlobUrl) {
          URL.revokeObjectURL(tempBlobUrl);
        }
      }
    };

    void loadExternalModel();

    return () => {
      cancelled = true;
      if (tempBlobUrl) {
        URL.revokeObjectURL(tempBlobUrl);
      }
    };
  }, [config.sourceType, config.presetId, config.customPhotoName, config.customUrl, config.customFileName, fileVersion]);

  const backdropCss =
    config.backdrop === 'green'
      ? 'bg-[#00ff00]'
      : config.backdrop === 'blue'
        ? 'bg-[#0000ff]'
        : config.backdrop === 'dark'
          ? 'bg-[#0f1024]'
          : config.backdrop === 'transparent'
            ? 'bg-transparent'
            : 'bg-gradient-to-b from-[#1a1338] via-[#14122d] to-[#0a0b1a]';

  const isChromaKey = config.backdrop === 'green' || config.backdrop === 'blue';

  return (
    <div className={`relative overflow-hidden select-none ${backdropCss} ${className}`}>
      {/* Subtle radial stage glow in club mode */}
      {config.backdrop === 'club' && (
        <div
          className="pointer-events-none absolute inset-0 transition-opacity duration-300"
          style={{
            background: `radial-gradient(circle at 50% 38%, ${config.accentColor || '#f59e0b'}${
              isSpeaking ? '38' : '1c'
            } 0%, transparent 68%)`,
          }}
        />
      )}

      {/* Three.js WebGL Canvas Mount */}
      <div ref={containerRef} className="w-full h-full" />

      {/* Loading Indicator */}
      {modelStatus.loading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/70 text-white gap-2 z-20">
          <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
          <span className="text-xs font-semibold">Loading 3D Avatar...</span>
        </div>
      )}

      {/* Top Live Badge (hidden during Green/Blue Chroma Key so OBS cuts clean) */}
      {showStatusOverlay && !isChromaKey && (
        <div className="pointer-events-none absolute top-2 left-2 right-2 flex items-center justify-between gap-2 z-10">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              isSpeaking
                ? 'bg-emerald-950/85 text-emerald-200 border-emerald-400/60'
                : isGenerating
                  ? 'bg-amber-950/85 text-amber-200 border-amber-400/50'
                  : 'bg-black/70 text-gray-200 border-white/15'
            }`}
          >
            {isSpeaking ? (
              <>
                <Volume2 className="w-2.5 h-2.5" />
                {mcName} • ON AIR
              </>
            ) : isGenerating ? (
              <>
                <Sparkles className="w-2.5 h-2.5" />
                Thinking...
              </>
            ) : (
              <>
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                {mcName}
              </>
            )}
          </span>
        </div>
      )}

      {/* Live Subtitles Caption Bar */}
      {config.showSubtitles && !isChromaKey && currentLine && (
        <div
          className={`pointer-events-none absolute left-2 right-2 bottom-2 z-10 ${
            compact ? 'px-2 py-1' : 'px-3 py-1.5'
          } rounded-lg bg-black/80 border border-white/15`}
        >
          <p
            className={`text-white leading-snug text-center ${
              compact ? 'text-[10px] line-clamp-2' : 'text-xs line-clamp-3'
            }`}
          >
            &ldquo;{currentLine}&rdquo;
          </p>
        </div>
      )}

      {/* Model Load Warning Banner */}
      {showStatusOverlay && modelStatus.error && !isChromaKey && (
        <div className="absolute left-2 right-2 bottom-2 z-20 px-2.5 py-1.5 rounded-lg bg-amber-950/90 border border-amber-500/40 text-[10px] text-amber-200">
          {modelStatus.error}
        </div>
      )}
    </div>
  );
};

export default AIMCAvatar3D;
