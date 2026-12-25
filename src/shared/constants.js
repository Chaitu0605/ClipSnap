/**
 * ClipSnap shared constants, palette, defaults, and message types.
 * Backend strictly uses port 8766 (PodSense uses port 8765).
 */

export const EXTENSION_NAME = 'ClipSnap';
export const EXTENSION_VERSION = '1.0.0';
export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8766';

export const OUTPUT_FORMATS = Object.freeze([
  { id: 'mp4', label: 'MP4 (H.264)' },
  { id: 'webm', label: 'WebM (VP9)' },
  { id: 'mp3', label: 'MP3 Audio' },
  { id: 'm4a', label: 'M4A Audio' }
]);

export const ASPECT_RATIOS = Object.freeze([
  { id: 'original', label: 'Original' },
  { id: '9:16', label: '9:16 Vertical' },
  { id: '1:1', label: '1:1 Square' }
]);

export const CROP_MODES = Object.freeze([
  { id: 'auto', label: 'Auto Video Only (Default)' },
  { id: 'manual', label: 'Manual Crop' },
  { id: 'original', label: 'Original Player' },
  { id: '16:9', label: '16:9 Landscape' },
  { id: '9:16', label: '9:16 Reels / Shorts' },
  { id: '1:1', label: '1:1 Square' },
  { id: 'full_tab', label: 'Full Tab' }
]);

export const QUALITY_PRESETS = Object.freeze([
  { id: 'original', label: 'Original' },
  { id: '1080p', label: '1080p' },
  { id: '720p', label: '720p' },
  { id: '480p', label: '480p' }
]);

export const COMPRESSION_PRESETS = Object.freeze([
  { id: 'high', label: 'High Quality' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'small', label: 'Small File' }
]);

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'clipsnap_settings',
  HISTORY: 'clipsnap_history'
});

export const DEFAULT_SETTINGS = Object.freeze({
  defaultFormat: 'mp4',
  defaultQuality: 'original',
  defaultAspect: 'original',
  defaultCropMode: 'auto',
  defaultCompression: 'balanced',
  countdownSeconds: 3, // 0, 3, or 5
  autoSaveOnStop: true,
  replayBufferEnabled: false, // explicit opt-in only
  backendUrl: DEFAULT_BACKEND_URL,
  backendToken: '' // user pastes token from backend/.env or backend/.clipsnap-token
});

export const MAX_HISTORY_ITEMS = 100;

export const MESSAGE_TYPES = Object.freeze({
  // Content <-> Popup / SW
  TOGGLE_PANEL: 'CLIPSNAP_TOGGLE_PANEL',
  MARK_START: 'CLIPSNAP_MARK_START',
  MARK_END: 'CLIPSNAP_MARK_END',
  GET_VIDEO_STATE: 'CLIPSNAP_GET_VIDEO_STATE',

  // Recording control (Popup/Panel -> SW -> Offscreen)
  REC_START: 'CLIPSNAP_REC_START',
  REC_PAUSE: 'CLIPSNAP_REC_PAUSE',
  REC_RESUME: 'CLIPSNAP_REC_RESUME',
  REC_STOP: 'CLIPSNAP_REC_STOP',
  REC_STATUS: 'CLIPSNAP_REC_STATUS',
  REC_STATE_CHANGED: 'CLIPSNAP_REC_STATE_CHANGED',
  REC_EXPORT_ERROR: 'CLIPSNAP_REC_EXPORT_ERROR',
  REC_CROP_UPDATE: 'CLIPSNAP_REC_CROP_UPDATE',
  REC_MANUAL_PREVIEW: 'CLIPSNAP_REC_MANUAL_PREVIEW',
  GET_VIDEO_CROP_RECT: 'CLIPSNAP_GET_VIDEO_CROP_RECT',

  // Optional 30s rolling replay buffer
  REPLAY_START: 'CLIPSNAP_REPLAY_START',
  REPLAY_STOP: 'CLIPSNAP_REPLAY_STOP',
  REPLAY_SAVE: 'CLIPSNAP_REPLAY_SAVE',

  // Offscreen internal messages
  OFFSCREEN_START: 'CLIPSNAP_OFFSCREEN_START',
  OFFSCREEN_PAUSE: 'CLIPSNAP_OFFSCREEN_PAUSE',
  OFFSCREEN_RESUME: 'CLIPSNAP_OFFSCREEN_RESUME',
  OFFSCREEN_STOP: 'CLIPSNAP_OFFSCREEN_STOP',
  OFFSCREEN_CROP_UPDATE: 'CLIPSNAP_OFFSCREEN_CROP_UPDATE',
  OFFSCREEN_REPLAY_SAVE: 'CLIPSNAP_OFFSCREEN_REPLAY_SAVE',
  OFFSCREEN_SAVE_BLOB: 'CLIPSNAP_OFFSCREEN_SAVE_BLOB',
  OFFSCREEN_REVOKE_URL: 'CLIPSNAP_OFFSCREEN_REVOKE_URL',

  // Backend health
  BACKEND_HEALTH: 'CLIPSNAP_BACKEND_HEALTH'
});
