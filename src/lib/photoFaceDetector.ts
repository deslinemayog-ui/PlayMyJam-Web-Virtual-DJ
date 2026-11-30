/**
 * Normalized facial landmarks in WebGL UV coordinates (x: 0..1 left-to-right, y: 0..1 bottom-to-top)
 * used by the 2.5D/3D talking photo shader for realistic lip-sync, jaw drop, blinks & head parallax.
 */
export interface PhotoFaceRig {
  detected: boolean;
  imageWidth: number;
  imageHeight: number;
  faceCenter: [number, number];
  faceRadius: [number, number];
  mouthCenter: [number, number];
  mouthHalfSize: [number, number];
  mouthLeft: [number, number];
  mouthRight: [number, number];
  chinBottomY: number;
  leftEye: [number, number];
  leftEyeSize: [number, number];
  rightEye: [number, number];
  rightEyeSize: [number, number];
  headTiltRad: number;
}

const MAX_DETECTION_DIM = 768;

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode uploaded photo.'));
    };
    img.src = url;
  });
}

function clamp01(v: number): number {
  return Math.max(0.01, Math.min(0.99, v));
}

/**
 * Detects exact face oval, mouth corners/lips, chin, and eyelids on an uploaded portrait photo.
 * Lazily imports MediaPipe only on photo upload, runs on CPU delegate (zero persistent GPU context),
 * and immediately closes the WASM FaceLandmarker in `finally` to reclaim ~200MB of RAM right away.
 */
export async function detectPhotoFaceRig(blob: Blob): Promise<PhotoFaceRig> {
  const img = await loadImageFromBlob(blob);
  const w = img.naturalWidth || 512;
  const h = img.naturalHeight || 512;

  const fallbackRig: PhotoFaceRig = {
    detected: false,
    imageWidth: w,
    imageHeight: h,
    faceCenter: [0.5, 0.54],
    faceRadius: [0.24, 0.3],
    mouthCenter: [0.5, 0.36],
    mouthHalfSize: [0.075, 0.022],
    mouthLeft: [0.425, 0.36],
    mouthRight: [0.575, 0.36],
    chinBottomY: 0.22,
    leftEye: [0.42, 0.58],
    leftEyeSize: [0.042, 0.02],
    rightEye: [0.58, 0.58],
    rightEyeSize: [0.042, 0.02],
    headTiltRad: 0,
  };

  let landmarker: { detect: (source: HTMLImageElement | HTMLCanvasElement) => { faceLandmarks?: Array<Array<{ x?: number; y?: number }>> }; close: () => void } | null = null;
  let tempCanvas: HTMLCanvasElement | null = null;

  try {
    // Dynamic import so @mediapipe/tasks-vision is NEVER loaded into memory unless user uploads a photo
    const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision');
    const vision = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm'
    );
    // Use CPU delegate for one-shot single-photo detection to avoid spinning up a persistent GPU/WebGL delegate
    landmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
        delegate: 'CPU',
      },
      runningMode: 'IMAGE',
      numFaces: 1,
    });

    // Downscale huge smartphone photos before detection so inference takes <100ms & <5MB RAM
    let detectSource: HTMLImageElement | HTMLCanvasElement = img;
    if (w > MAX_DETECTION_DIM || h > MAX_DETECTION_DIM) {
      const scale = MAX_DETECTION_DIM / Math.max(w, h);
      tempCanvas = document.createElement('canvas');
      tempCanvas.width = Math.max(64, Math.round(w * scale));
      tempCanvas.height = Math.max(64, Math.round(h * scale));
      const ctx2d = tempCanvas.getContext('2d');
      if (ctx2d) {
        ctx2d.drawImage(img, 0, 0, tempCanvas.width, tempCanvas.height);
        detectSource = tempCanvas;
      }
    }

    const result = landmarker.detect(detectSource);
    const lm = result?.faceLandmarks?.[0];
    if (!lm || lm.length < 400) {
      return fallbackRig;
    }

    // Convert MediaPipe top-left (x, y) into WebGL UV bottom-left (x, 1 - y)
    const pt = (idx: number): [number, number] => {
      const p = lm[idx];
      return [clamp01(p?.x ?? 0.5), clamp01(1 - (p?.y ?? 0.5))];
    };

    const mouthLeft = pt(61);
    const mouthRight = pt(291);
    const upperInner = pt(13);
    const lowerInner = pt(14);
    const upperOuter = pt(0);
    const lowerOuter = pt(17);

    const mouthCenterX = (mouthLeft[0] + mouthRight[0]) * 0.5;
    const mouthCenterY = (upperInner[1] + lowerInner[1]) * 0.5;
    const mouthHalfW = Math.max(0.02, Math.hypot(mouthRight[0] - mouthLeft[0], mouthRight[1] - mouthLeft[1]) * 0.5);
    const lipThickness = Math.max(0.012, Math.abs(upperOuter[1] - lowerOuter[1]) * 0.5);

    const chin = pt(152);
    const forehead = pt(10);
    const leftCheek = pt(234);
    const rightCheek = pt(454);

    const faceCenterX = (leftCheek[0] + rightCheek[0]) * 0.5;
    const faceCenterY = (forehead[1] + chin[1]) * 0.5;
    const faceRadiusX = Math.max(0.08, Math.abs(rightCheek[0] - leftCheek[0]) * 0.54);
    const faceRadiusY = Math.max(0.1, Math.abs(forehead[1] - chin[1]) * 0.56);

    // Eyes (viewer's left: 33..133 / 159..145; viewer's right: 362..263 / 386..374)
    const lOuter = pt(33);
    const lInner = pt(133);
    const lTop = pt(159);
    const lBot = pt(145);
    const leftEye: [number, number] = [(lOuter[0] + lInner[0]) * 0.5, (lTop[1] + lBot[1]) * 0.5];
    const leftEyeSize: [number, number] = [
      Math.max(0.015, Math.abs(lInner[0] - lOuter[0]) * 0.56),
      Math.max(0.008, Math.abs(lTop[1] - lBot[1]) * 0.72),
    ];

    const rInner = pt(362);
    const rOuter = pt(263);
    const rTop = pt(386);
    const rBot = pt(374);
    const rightEye: [number, number] = [(rInner[0] + rOuter[0]) * 0.5, (rTop[1] + rBot[1]) * 0.5];
    const rightEyeSize: [number, number] = [
      Math.max(0.015, Math.abs(rOuter[0] - rInner[0]) * 0.56),
      Math.max(0.008, Math.abs(rTop[1] - rBot[1]) * 0.72),
    ];

    const headTiltRad = Math.atan2(rightEye[1] - leftEye[1], rightEye[0] - leftEye[0]);

    return {
      detected: true,
      imageWidth: w,
      imageHeight: h,
      faceCenter: [faceCenterX, faceCenterY],
      faceRadius: [faceRadiusX, faceRadiusY],
      mouthCenter: [mouthCenterX, mouthCenterY],
      mouthHalfSize: [mouthHalfW, lipThickness],
      mouthLeft,
      mouthRight,
      chinBottomY: chin[1],
      leftEye,
      leftEyeSize,
      rightEye,
      rightEyeSize,
      headTiltRad,
    };
  } catch (err) {
    console.warn('[PhotoFaceDetector] Face landmark detection unavailable, using fallback:', err);
    return fallbackRig;
  } finally {
    if (landmarker) {
      try {
        landmarker.close();
      } catch {
        // ignore close errors
      }
      landmarker = null;
    }
    if (tempCanvas) {
      tempCanvas.width = 0;
      tempCanvas.height = 0;
      tempCanvas = null;
    }
  }
}
