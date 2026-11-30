import type { AIMCEventType } from '@/lib/playServerApi';
import type { LiveMouthTelemetry } from '@/lib/geminiLiveMC';
import type { PhotoFaceRig } from '@/lib/photoFaceDetector';

export type AvatarSourceType = 'photo' | 'preset' | 'builtin' | 'file' | 'url';
export type AvatarBackdropMode = 'club' | 'green' | 'blue' | 'dark' | 'transparent';
export type AvatarCameraFraming = 'closeup' | 'bust' | 'upper';

export interface StarterAvatarPreset {
  id: string;
  name: string;
  role: string;
  modelPath: string;
  thumbnailPath: string;
  accentColor: string;
}

/**
 * Bundled CC0 Public Domain VRM starter avatars (from Polygonal-Mind 100Avatars R3 / Open Source Avatars).
 * All include verified full vowel lip-sync blendshapes (aa, ih, ou, ee, oh) & expressions.
 */
export const STARTER_VRM_AVATARS: StarterAvatarPreset[] = [
  {
    id: 'cyberpal',
    name: 'Cyberpal',
    role: 'Neon Visor DJ',
    modelPath: './avatars/cyberpal.vrm',
    thumbnailPath: './avatars/cyberpal.jpg',
    accentColor: '#10b981',
  },
  {
    id: 'anna',
    name: 'Anna',
    role: 'Kitsune Club MC',
    modelPath: './avatars/anna.vrm',
    thumbnailPath: './avatars/anna.jpg',
    accentColor: '#ec4899',
  },
  {
    id: 'urbantv',
    name: 'UrbanTV',
    role: 'Electronic DJ',
    modelPath: './avatars/urbantv.vrm',
    thumbnailPath: './avatars/urbantv.jpg',
    accentColor: '#f59e0b',
  },
  {
    id: 'vladi',
    name: 'Vladi',
    role: 'Hype Hoodie MC',
    modelPath: './avatars/vladi.vrm',
    thumbnailPath: './avatars/vladi.jpg',
    accentColor: '#a855f7',
  },
];

export function resolvePublicAssetUrl(relativePath: string): string {
  if (typeof window === 'undefined') return relativePath;
  try {
    return new URL(relativePath, window.location.href).toString();
  } catch {
    return relativePath;
  }
}

export interface AIMCAvatarConfig {
  enabled: boolean;
  sourceType: AvatarSourceType;
  presetId: string;
  customPhotoName: string;
  customFileName: string;
  customUrl: string;
  backdrop: AvatarBackdropMode;
  framing: AvatarCameraFraming;
  showSubtitles: boolean;
  headBobIntensity: number; // 0 - 100
  lipSyncSensitivity: number; // 50 - 200 (%)
  accentColor: string;
}

export const DEFAULT_AVATAR_CONFIG: AIMCAvatarConfig = {
  enabled: false,
  sourceType: 'preset',
  presetId: 'cyberpal',
  customPhotoName: '',
  customFileName: '',
  customUrl: '',
  backdrop: 'club',
  framing: 'bust',
  showSubtitles: true,
  headBobIntensity: 65,
  lipSyncSensitivity: 115,
  accentColor: '#10b981',
};

const AVATAR_CONFIG_STORAGE_KEY = 'playmyjam_mc_avatar_config_v1';
const AVATAR_IDB_NAME = 'playmyjam_3d_avatar_db';
const AVATAR_IDB_STORE = 'models';
const AVATAR_IDB_MODEL_KEY = 'custom_mc_avatar';
const AVATAR_IDB_PHOTO_KEY = 'custom_mc_photo';
const AVATAR_CHANNEL_NAME = 'playmyjam_mc_avatar_sync_v1';

export function loadSavedAvatarConfig(): AIMCAvatarConfig {
  try {
    const raw = localStorage.getItem(AVATAR_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_AVATAR_CONFIG;
    const parsed = JSON.parse(raw);
    const validSource: AvatarSourceType =
      parsed.sourceType === 'photo' ||
      parsed.sourceType === 'preset' ||
      parsed.sourceType === 'builtin' ||
      parsed.sourceType === 'file' ||
      parsed.sourceType === 'url'
        ? parsed.sourceType
        : 'preset';
    const validPresetId = STARTER_VRM_AVATARS.some((p) => p.id === parsed.presetId)
      ? parsed.presetId
      : DEFAULT_AVATAR_CONFIG.presetId;
    const validBackdrop: AvatarBackdropMode =
      parsed.backdrop === 'green' ||
      parsed.backdrop === 'blue' ||
      parsed.backdrop === 'dark' ||
      parsed.backdrop === 'transparent'
        ? parsed.backdrop
        : 'club';
    const validFraming: AvatarCameraFraming =
      parsed.framing === 'closeup' || parsed.framing === 'upper' ? parsed.framing : 'bust';

    return {
      ...DEFAULT_AVATAR_CONFIG,
      ...parsed,
      enabled: parsed.enabled === true,
      sourceType: validSource,
      presetId: validPresetId,
      customPhotoName: typeof parsed.customPhotoName === 'string' ? parsed.customPhotoName : '',
      backdrop: validBackdrop,
      framing: validFraming,
      showSubtitles: parsed.showSubtitles !== false,
      headBobIntensity: Math.max(0, Math.min(100, Number(parsed.headBobIntensity ?? 65))),
      lipSyncSensitivity: Math.max(50, Math.min(200, Number(parsed.lipSyncSensitivity ?? 115))),
      accentColor: typeof parsed.accentColor === 'string' && parsed.accentColor ? parsed.accentColor : '#f59e0b',
    };
  } catch {
    return DEFAULT_AVATAR_CONFIG;
  }
}

export function saveAvatarConfig(cfg: AIMCAvatarConfig): void {
  try {
    localStorage.setItem(AVATAR_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Automatically ensures Ready Player Me `.glb` URLs include ARKit + Oculus Visemes
 * morph targets so 3D lip-sync and eye blinks always work out of the box.
 */
export function normalizeAvatarModelUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (/readyplayer\.me$/i.test(parsed.hostname) && /\.glb$/i.test(parsed.pathname)) {
      if (!parsed.searchParams.has('morphTargets')) {
        parsed.searchParams.set('morphTargets', 'ARKit,Oculus Visemes');
      }
      return parsed.toString();
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

function openAvatarDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(AVATAR_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(AVATAR_IDB_STORE)) {
        db.createObjectStore(AVATAR_IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB failed to open'));
  });
}

export interface StoredAvatarModelRecord {
  blob: Blob;
  fileName: string;
  size: number;
  updatedAt: number;
}

export interface StoredAvatarPhotoRecord {
  blob: Blob;
  fileName: string;
  size: number;
  faceRig: PhotoFaceRig;
  updatedAt: number;
}

export async function saveCustomAvatarPhoto(
  file: File | Blob,
  fileName: string,
  faceRig: PhotoFaceRig
): Promise<void> {
  const db = await openAvatarDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AVATAR_IDB_STORE, 'readwrite');
    const store = tx.objectStore(AVATAR_IDB_STORE);
    const record: StoredAvatarPhotoRecord = {
      blob: file,
      fileName,
      size: file.size,
      faceRig,
      updatedAt: Date.now(),
    };
    store.put(record, AVATAR_IDB_PHOTO_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to save uploaded photo'));
    };
  });
}

export async function loadCustomAvatarPhoto(): Promise<StoredAvatarPhotoRecord | null> {
  try {
    const db = await openAvatarDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AVATAR_IDB_STORE, 'readonly');
      const req = tx.objectStore(AVATAR_IDB_STORE).get(AVATAR_IDB_PHOTO_KEY);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as StoredAvatarPhotoRecord) || null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error || new Error('Failed to load uploaded photo'));
      };
    });
  } catch {
    return null;
  }
}

export async function clearCustomAvatarPhoto(): Promise<void> {
  try {
    const db = await openAvatarDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AVATAR_IDB_STORE, 'readwrite');
      tx.objectStore(AVATAR_IDB_STORE).delete(AVATAR_IDB_PHOTO_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Failed to clear uploaded photo'));
      };
    });
  } catch {
    // ignore
  }
}

export async function saveCustomAvatarBlob(file: File | Blob, fileName: string): Promise<void> {
  const db = await openAvatarDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(AVATAR_IDB_STORE, 'readwrite');
    const store = tx.objectStore(AVATAR_IDB_STORE);
    const record: StoredAvatarModelRecord = {
      blob: file,
      fileName,
      size: file.size,
      updatedAt: Date.now(),
    };
    store.put(record, AVATAR_IDB_MODEL_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to store custom 3D avatar'));
    };
  });
}

export async function loadCustomAvatarBlob(): Promise<StoredAvatarModelRecord | null> {
  try {
    const db = await openAvatarDB();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AVATAR_IDB_STORE, 'readonly');
      const store = tx.objectStore(AVATAR_IDB_STORE);
      const req = store.get(AVATAR_IDB_MODEL_KEY);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as StoredAvatarModelRecord) || null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error || new Error('Failed to load custom 3D avatar'));
      };
    });
  } catch {
    return null;
  }
}

export async function clearCustomAvatarBlob(): Promise<void> {
  try {
    const db = await openAvatarDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AVATAR_IDB_STORE, 'readwrite');
      tx.objectStore(AVATAR_IDB_STORE).delete(AVATAR_IDB_MODEL_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Failed to clear custom 3D avatar'));
      };
    });
  } catch {
    // ignore
  }
}

// ============================================================================
// Cross-Window Real-Time Sync (Main VirtualDJ <-> Pop-Out OBS/TikTok Stage)
// ============================================================================

export interface AvatarSyncTelemetryPayload {
  type: 'telemetry';
  telemetry: LiveMouthTelemetry;
  isSpeaking: boolean;
  isGenerating: boolean;
  eventType: AIMCEventType | null;
  currentLine: string;
  mcName: string;
  isMusicPlaying: boolean;
  timestamp: number;
}

export interface AvatarSyncConfigPayload {
  type: 'config';
  config: AIMCAvatarConfig;
  fileVersion: number;
}

export interface AvatarSyncHelloPayload {
  type: 'hello';
}

export interface AvatarSyncByePayload {
  type: 'bye';
}

export type AvatarSyncMessage =
  | AvatarSyncTelemetryPayload
  | AvatarSyncConfigPayload
  | AvatarSyncHelloPayload
  | AvatarSyncByePayload;

export function createAvatarSyncChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  try {
    return new BroadcastChannel(AVATAR_CHANNEL_NAME);
  } catch {
    return null;
  }
}
