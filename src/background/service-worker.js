/**
 * ClipSnap MV3 Service Worker.
 * - Creates/manages the offscreen MediaRecorder document
 * - Obtains chrome.tabCapture streamId ONLY on explicit user action
 * - Tracks live recording state & displays clear red REC badge (never records secretly)
 * - Auto-saves stopped recordings & replay clips via chrome.downloads
 * - Handles keyboard commands (Alt+Shift+C / A / E / R)
 */

import { MESSAGE_TYPES } from '../shared/constants.js';
import { addHistoryEntry, getSettings } from '../shared/storage.js';
import { isLocalBackendUrl, sanitizeFilename } from '../shared/time.js';

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';
const pendingDownloadUrls = new Map();

let recState = {
  status: 'idle', // 'idle' | 'recording' | 'paused' | 'replay_active'
  tabId: null,
  startedAt: 0,
  pausedAccumMs: 0,
  pausedAt: 0,
  filename: ''
};

async function ensureOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });
  if (contexts.length > 0) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
    justification: 'User-initiated tab video/audio recording with audible playback passthrough.'
  });
}

function updateBadge() {
  try {
    if (recState.status === 'recording') {
      chrome.action.setBadgeBackgroundColor({ color: '#EF4444' });
      chrome.action.setBadgeText({ text: 'REC' });
    } else if (recState.status === 'paused') {
      chrome.action.setBadgeBackgroundColor({ color: '#F59E0B' });
      chrome.action.setBadgeText({ text: 'II' });
    } else if (recState.status === 'replay_active') {
      chrome.action.setBadgeBackgroundColor({ color: '#8B5CF6' });
      chrome.action.setBadgeText({ text: '30s' });
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore tab/badge errors
  }
}

function broadcastState() {
  updateBadge();
  chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_STATE_CHANGED, state: recState }).catch(() => {});
  if (recState.tabId) {
    chrome.tabs.sendMessage(recState.tabId, { type: MESSAGE_TYPES.REC_STATE_CHANGED, state: recState }).catch(() => {});
  }
}

async function startTabCapture(tabId, { filename, isReplay = false, cropMode = '', cropMeta = null } = {}) {
  if (!tabId) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  }
  if (!tabId) return { ok: false, error: 'No active tab found.' };
  if (recState.status !== 'idle') {
    return { ok: false, error: 'Recording or replay buffer is already active.' };
  }

  await ensureOffscreenDocument();
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (err) {
    return { ok: false, error: err?.message || 'tabCapture permission denied or unsupported tab.' };
  }

  const msgCropMode = cropMode;
  let resolvedCropMeta = cropMeta;
  const settings = await getSettings();
  const resolvedCropMode = msgCropMode || settings.defaultCropMode || 'auto';
  if (!resolvedCropMeta && resolvedCropMode !== 'full_tab') {
    const geom = await chrome.tabs.sendMessage(tabId, { type: MESSAGE_TYPES.GET_VIDEO_CROP_RECT }).catch(() => null);
    if (geom?.valid && geom?.cssRect) {
      resolvedCropMeta = {
        cssRect: geom.cssRect,
        viewportWidth: geom.viewportWidth,
        viewportHeight: geom.viewportHeight,
        videoWidth: geom.videoWidth,
        videoHeight: geom.videoHeight,
        devicePixelRatio: geom.devicePixelRatio
      };
    }
  }

  const safeName = sanitizeFilename(filename || `clipsnap-${Date.now()}`, 'mp4');
  const res = await chrome.runtime.sendMessage({
    type: MESSAGE_TYPES.OFFSCREEN_START,
    streamId,
    filename: safeName,
    isReplay,
    cropMode: resolvedCropMode,
    cropMeta: resolvedCropMeta,
    backendUrl: settings.backendUrl || 'http://127.0.0.1:8766',
    backendToken: settings.backendToken || ''
  });

  if (res?.ok) {
    recState = {
      status: isReplay ? 'replay_active' : 'recording',
      tabId,
      startedAt: Date.now(),
      pausedAccumMs: 0,
      pausedAt: 0,
      filename: safeName
    };
    broadcastState();
    return { ok: true, state: recState };
  }
  return { ok: false, error: res?.error || 'Failed to start MediaRecorder.' };
}

async function checkBackendHealth(endpointOverride = '') {
  const settings = await getSettings();
  const base = (endpointOverride || settings.backendUrl || 'http://127.0.0.1:8766').replace(/\/+$/, '');
  if (!isLocalBackendUrl(base)) {
    return { ok: false, error: 'Only localhost (127.0.0.1 / localhost) backend URLs are permitted.' };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${base}/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: data?.status === 'ok', ...data };
  } catch {
    return { ok: false, error: 'Backend offline (port 8766)' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg?.type) return false;

  if (msg.type === MESSAGE_TYPES.REC_STATUS) {
    sendResponse({ state: recState });
    return false;
  }

  if (msg.type === MESSAGE_TYPES.REC_START) {
    const tabId = msg.tabId || sender?.tab?.id;
    startTabCapture(tabId, {
      filename: msg.filename,
      isReplay: false,
      cropMode: msg.cropMode || '',
      cropMeta: msg.cropMeta || null
    }).then(sendResponse);
    return true;
  }

  if (msg.type === MESSAGE_TYPES.REC_CROP_UPDATE) {
    if (recState.status !== 'idle' && msg.cropMeta) {
      chrome.runtime.sendMessage({
        type: MESSAGE_TYPES.OFFSCREEN_CROP_UPDATE,
        cropMeta: msg.cropMeta
      }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === MESSAGE_TYPES.REPLAY_START) {
    const tabId = msg.tabId || sender?.tab?.id;
    startTabCapture(tabId, {
      filename: msg.filename || 'clipsnap-replay-30s.webm',
      isReplay: true,
      cropMode: msg.cropMode || ''
    }).then(sendResponse);
    return true;
  }

  if (msg.type === MESSAGE_TYPES.REPLAY_SAVE) {
    (async () => {
      const settings = await getSettings();
      const fname = sanitizeFilename(msg.filename || `clipsnap-replay-${Date.now()}`, 'mp4');
      const res = await chrome.runtime.sendMessage({
        type: MESSAGE_TYPES.OFFSCREEN_REPLAY_SAVE,
        filename: fname,
        backendUrl: settings.backendUrl || 'http://127.0.0.1:8766',
        backendToken: settings.backendToken || ''
      });
      sendResponse(res || { ok: false, error: 'Replay save failed.' });
    })();
    return true;
  }

  if (msg.type === MESSAGE_TYPES.REC_PAUSE) {
    chrome.runtime.sendMessage({ type: MESSAGE_TYPES.OFFSCREEN_PAUSE }).then((res) => {
      if (res?.ok && recState.status === 'recording') {
        recState.status = 'paused';
        recState.pausedAt = Date.now();
        broadcastState();
      }
      sendResponse(res || { ok: false });
    });
    return true;
  }

  if (msg.type === MESSAGE_TYPES.REC_RESUME) {
    chrome.runtime.sendMessage({ type: MESSAGE_TYPES.OFFSCREEN_RESUME }).then((res) => {
      if (res?.ok && recState.status === 'paused') {
        recState.pausedAccumMs += Date.now() - recState.pausedAt;
        recState.pausedAt = 0;
        recState.status = 'recording';
        broadcastState();
      }
      sendResponse(res || { ok: false });
    });
    return true;
  }

  if (msg.type === MESSAGE_TYPES.REC_STOP || msg.type === MESSAGE_TYPES.REPLAY_STOP) {
    const activeTabId = recState.tabId;
    chrome.runtime.sendMessage({ type: MESSAGE_TYPES.OFFSCREEN_STOP }).then((res) => {
      recState = { status: 'idle', tabId: null, startedAt: 0, pausedAccumMs: 0, pausedAt: 0, filename: '' };
      broadcastState();
      if (!res?.ok && res?.error && activeTabId) {
        chrome.tabs.sendMessage(activeTabId, { type: MESSAGE_TYPES.REC_EXPORT_ERROR, error: res.error }).catch(() => {});
      }
      sendResponse(res || { ok: true });
    });
    return true;
  }

  if (msg.type === MESSAGE_TYPES.REC_EXPORT_ERROR) {
    chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_EXPORT_ERROR, error: msg.error }).catch(() => {});
    if (recState.tabId) {
      chrome.tabs.sendMessage(recState.tabId, { type: MESSAGE_TYPES.REC_EXPORT_ERROR, error: msg.error }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === MESSAGE_TYPES.REC_MANUAL_PREVIEW) {
    const targetTabId = recState.tabId;
    if (targetTabId) {
      chrome.tabs.sendMessage(targetTabId, msg)
        .then((res) => sendResponse(res || { handled: true }))
        .catch(() => sendResponse({ handled: false }));
      return true;
    }
    sendResponse({ handled: false });
    return false;
  }

  if (msg.type === MESSAGE_TYPES.OFFSCREEN_SAVE_BLOB) {
    (async () => {
      const fmt = msg.format || 'mp4';
      const safeName = sanitizeFilename(msg.filename || `clipsnap-${Date.now()}`, fmt);
      const downloadUrl = msg.blobUrl || msg.dataUrl;
      if (!downloadUrl) {
        sendResponse({ ok: false, error: 'Missing download URL.' });
        return;
      }
      try {
        const downloadId = await chrome.downloads.download({
          url: downloadUrl,
          filename: safeName,
          saveAs: false
        });
        if (msg.blobUrl && typeof downloadId === 'number') {
          pendingDownloadUrls.set(downloadId, msg.blobUrl);
        }
        await addHistoryEntry({
          filename: safeName,
          format: fmt,
          durationSec: msg.durationSec || 0,
          mode: msg.mode || 'record',
          aspect: 'original'
        });
        sendResponse({ ok: true, downloadId });
      } catch (err) {
        if (msg.blobUrl) {
          chrome.runtime.sendMessage({ type: MESSAGE_TYPES.OFFSCREEN_REVOKE_URL, blobUrl: msg.blobUrl }).catch(() => {});
        }
        sendResponse({ ok: false, error: err?.message || 'Download failed.' });
      }
    })();
    return true;
  }

  if (msg.type === MESSAGE_TYPES.BACKEND_HEALTH) {
    checkBackendHealth(msg.endpoint).then(sendResponse);
    return true;
  }

  return false;
});

chrome.downloads.onChanged.addListener((delta) => {
  const blobUrl = pendingDownloadUrls.get(delta.id);
  if (!blobUrl) return;
  const state = delta.state?.current;
  if (state === 'complete' || state === 'interrupted') {
    pendingDownloadUrls.delete(delta.id);
    chrome.runtime.sendMessage({ type: MESSAGE_TYPES.OFFSCREEN_REVOKE_URL, blobUrl }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  if (command === 'toggle-panel') {
    chrome.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.TOGGLE_PANEL }).catch(() => {});
  } else if (command === 'mark-start') {
    chrome.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.MARK_START }).catch(() => {});
  } else if (command === 'mark-end') {
    chrome.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.MARK_END }).catch(() => {});
  } else if (command === 'toggle-recording') {
    if (recState.status === 'idle') {
      await startTabCapture(tab.id, { filename: `clipsnap-${Date.now()}.webm` });
    } else {
      chrome.runtime.sendMessage({ type: MESSAGE_TYPES.OFFSCREEN_STOP }).catch(() => {});
      recState = { status: 'idle', tabId: null, startedAt: 0, pausedAccumMs: 0, pausedAt: 0, filename: '' };
      broadcastState();
    }
  }
});
