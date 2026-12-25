/**
 * ClipSnap YouTube content orchestrator.
 * - Injects a crisp purple scissors icon button beside YouTube player controls (.ytp-right-controls)
 * - Supports normal, theater, and fullscreen modes (reparents Shadow DOM panel into fullscreenElement)
 * - Tracks SPA navigation (yt-navigate-finish)
 * - Previews selected clip intervals (seek to start, auto-pause at end)
 * - Coordinates authorized local media processing & real-time tabCapture recording
 */

import { MESSAGE_TYPES } from '../shared/constants.js';
import { addHistoryEntry, getSettings } from '../shared/storage.js';
import { ClipSnapPanel } from './panel.js';
import { getActiveVideoCropInfo } from './video-geometry.js';

const SCISSORS_BTN_ID = 'clipsnap-player-btn';

function makeScissorsSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');

  const shapes = [
    ['circle', { cx: '6', cy: '6', r: '3' }],
    ['circle', { cx: '6', cy: '18', r: '3' }],
    ['line', { x1: '20', y1: '4', x2: '8.12', y2: '15.88' }],
    ['line', { x1: '14.47', y1: '14.48', x2: '20', y2: '20' }],
    ['line', { x1: '8.12', y1: '8.12', x2: '12', y2: '12' }]
  ];
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  }
  return svg;
}

class ClipSnapYouTubeController {
  constructor() {
    this.panel = null;
    this.settings = null;
    this.previewTimer = null;
    this.intervalRecTimer = null;
    this.controlsObserver = null;
    this.resizeObserver = null;
    this.directRecorder = null;
    this.directChunks = [];
    this.cropUpdateTimer = null;
    this.isTabCapturing = false;
  }

  getVideo() {
    return (
      document.querySelector('#movie_player video.html5-main-video') ||
      document.querySelector('video.html5-main-video') ||
      document.querySelector('video')
    );
  }

  getFullscreenHost() {
    return document.fullscreenElement || document.body;
  }

  getVideoTitle() {
    const h1 = document.querySelector('h1.ytd-watch-metadata yt-formatted-string');
    return (h1?.textContent?.trim() || document.title.replace(/\s*-\s*YouTube$/i, '')).trim();
  }

  async init() {
    this.settings = await getSettings();
    this.panel = new ClipSnapPanel({
      settings: this.settings,
      getVideoMeta: () => {
        const v = this.getVideo();
        return {
          currentTime: Number(v?.currentTime || 0),
          duration: Number.isFinite(v?.duration) ? v.duration : 0,
          title: this.getVideoTitle()
        };
      },
      onPreview: (startSec, endSec) => this.previewInterval(startSec, endSec),
      onRecordInterval: (startSec, endSec, filename, cropMode) => this.recordInterval(startSec, endSec, filename, cropMode),
      onRecCommand: (type, payload) => this.handleRecCommand(type, payload),
      onJobComplete: (entry) => addHistoryEntry(entry)
    });

    this.panel.mount(this.getFullscreenHost());
    this.injectScissorsButton();
    this.watchControls();
    this.watchVideoGeometry();
    this.bindEvents();
  }

  watchVideoGeometry() {
    const scheduleUpdate = () => {
      if (!this.isTabCapturing) return;
      clearTimeout(this.cropUpdateTimer);
      this.cropUpdateTimer = setTimeout(() => {
        const info = getActiveVideoCropInfo(document, window);
        if (info.valid) {
          this.sendSafe({
            type: MESSAGE_TYPES.REC_CROP_UPDATE,
            cropMeta: {
              cssRect: info.cssRect,
              viewportWidth: info.viewportWidth,
              viewportHeight: info.viewportHeight,
              videoWidth: info.videoWidth,
              videoHeight: info.videoHeight,
              devicePixelRatio: info.devicePixelRatio
            }
          });
        }
      }, 60);
    };
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    document.addEventListener('fullscreenchange', scheduleUpdate);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(scheduleUpdate);
      const v = this.getVideo();
      if (v) this.resizeObserver.observe(v);
    }
  }

  async handleRecCommand(type, payload = {}) {
    if (type === MESSAGE_TYPES.REC_START) {
      const cropMode = payload.cropMode || 'auto';
      if (cropMode !== 'full_tab') {
        const directRes = await this.tryDirectVideoCapture({
          filename: payload.filename || `clipsnap-${Date.now()}`,
          cropMode
        });
        if (!directRes?.fallback) {
          return directRes;
        }
      }
      const geom = getActiveVideoCropInfo(document, window);
      return this.sendSafe({
        type,
        ...payload,
        cropMode,
        cropMeta: geom.valid
          ? {
              cssRect: geom.cssRect,
              viewportWidth: geom.viewportWidth,
              viewportHeight: geom.viewportHeight,
              videoWidth: geom.videoWidth,
              videoHeight: geom.videoHeight,
              devicePixelRatio: geom.devicePixelRatio
            }
          : null
      });
    }
    if (type === MESSAGE_TYPES.REC_STOP && this.directRecorder && this.directRecorder.state !== 'inactive') {
      return this.stopDirectVideoCapture();
    }
    if (type === MESSAGE_TYPES.REC_PAUSE && this.directRecorder?.state === 'recording') {
      this.directRecorder.pause();
      this.panel?.updateRecordingState({ status: 'paused', startedAt: this.directStartedAt, pausedAt: Date.now(), pausedAccumMs: this.directPausedMs });
      return { ok: true };
    }
    if (type === MESSAGE_TYPES.REC_RESUME && this.directRecorder?.state === 'paused') {
      this.directPausedMs += Date.now() - this.directPausedAt;
      this.directRecorder.resume();
      this.panel?.updateRecordingState({ status: 'recording', startedAt: this.directStartedAt, pausedAccumMs: this.directPausedMs });
      return { ok: true };
    }
    return this.sendSafe({ type, ...payload });
  }

  async tryDirectVideoCapture({ filename, cropMode }) {
    const v = this.getVideo();
    const geom = getActiveVideoCropInfo(document, window);
    if (!v || !geom.canCaptureStream || typeof MediaRecorder === 'undefined') {
      return { fallback: true };
    }
    let stream;
    try {
      stream = typeof v.captureStream === 'function' ? v.captureStream() : v.mozCaptureStream();
    } catch {
      return { fallback: true };
    }
    if (!stream || stream.getVideoTracks().length === 0 || stream.getAudioTracks().length === 0) {
      return { fallback: true };
    }

    const mimeType = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      .find((m) => MediaRecorder.isTypeSupported(m));
    if (!mimeType) return { fallback: true };

    try {
      this.directChunks = [];
      this.directFilename = filename;
      this.directCropMode = cropMode;
      this.directStartedAt = Date.now();
      this.directPausedMs = 0;
      this.directPausedAt = 0;
      this.directRecorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
      this.directRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.directChunks.push(e.data);
      };
      this.directRecorder.start(1000);
      this.panel?.updateRecordingState({ status: 'recording', startedAt: this.directStartedAt, pausedAccumMs: 0 });
      return { ok: true, method: 'captureStream' };
    } catch {
      this.directRecorder = null;
      return { fallback: true };
    }
  }

  stopDirectVideoCapture() {
    return new Promise((resolve) => {
      const rec = this.directRecorder;
      if (!rec || rec.state === 'inactive') {
        resolve({ ok: false, error: 'No active captureStream recording.' });
        return;
      }
      rec.onstop = async () => {
        this.directRecorder = null;
        this.panel?.updateRecordingState({ status: 'idle' });
        try {
          if (this.directChunks.length === 0) throw new Error('No video chunks captured.');
          const blob = new Blob(this.directChunks, { type: 'video/webm' });
          this.directChunks = [];
          const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
          if (header[0] !== 0x1a || header[1] !== 0x45 || header[2] !== 0xdf || header[3] !== 0xa3) {
            throw new Error('Captured WebM is missing valid EBML header (1A 45 DF A3).');
          }
          const cfg = await getSettings();
          const base = (cfg.backendUrl || 'http://127.0.0.1:8766').replace(/\/+$/, '');
          const token = (cfg.backendToken || '').trim();
          if (!token) throw new Error('Backend auth token missing in ClipSnap Settings.');

          const baseName = String(this.directFilename || 'clipsnap-recording').replace(/\.[^.]+$/, '');
          const fd = new FormData();
          fd.append('file', blob, `${baseName}.webm`);
          fd.append('mode', 'record');
          fd.append('crop_mode', this.directCropMode || 'auto');
          fd.append('filename', baseName);
          fd.append('output_format', 'mp4');

          const res = await fetch(`${base}/recordings/export`, {
            method: 'POST',
            headers: { 'X-ClipSnap-Token': token },
            body: fd
          });
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.detail || `Backend export failed (HTTP ${res.status}).`);
          }
          const result = await res.json();
          if (this.directCropMode !== 'full_tab') {
            this.panel?.openManualCropEditor({
              jobId: result.job_id,
              filename: result.filename,
              downloadUrl: `${base}${result.download_url}`,
              width: result.width,
              height: result.height,
              durationSec: result.duration_sec,
              croppedPreview: this.directCropMode !== 'manual'
            });
            resolve({ ok: true, preview: true });
            return;
          }
          const dlRes = await fetch(`${base}${result.download_url}`, { headers: { 'X-ClipSnap-Token': token } });
          const mp4Blob = await dlRes.blob();
          const url = URL.createObjectURL(mp4Blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = result.filename || `${baseName}.mp4`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          await addHistoryEntry({
            filename: result.filename,
            format: 'mp4',
            durationSec: result.duration_sec || 0,
            mode: 'record',
            aspect: this.directCropMode || 'auto'
          });
          resolve({ ok: true });
        } catch (err) {
          const msg = err?.message || 'Export failed.';
          this.panel?.showError(msg);
          resolve({ ok: false, error: msg });
        }
      };
      if (rec.state === 'paused') rec.resume();
      rec.stop();
    });
  }

  injectScissorsButton() {
    const controls = document.querySelector('.ytp-right-controls');
    if (!controls || document.getElementById(SCISSORS_BTN_ID)) return;

    const btn = document.createElement('button');
    btn.id = SCISSORS_BTN_ID;
    btn.type = 'button';
    btn.className = 'ytp-button';
    btn.title = 'ClipSnap – Clip & Record (Alt+Shift+C)';
    btn.setAttribute('aria-label', 'Open ClipSnap');
    btn.style.display = 'inline-flex';
    btn.style.alignItems = 'center';
    btn.style.justifyContent = 'center';
    btn.style.color = '#A78BFA';
    btn.style.verticalAlign = 'top';
    btn.appendChild(makeScissorsSvg());

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.panel?.toggle();
    });

    controls.insertBefore(btn, controls.firstChild);
  }

  watchControls() {
    if (this.controlsObserver) return;
    this.controlsObserver = new MutationObserver(() => {
      if (!document.getElementById(SCISSORS_BTN_ID)) {
        this.injectScissorsButton();
      }
    });
    this.controlsObserver.observe(document.body, { childList: true, subtree: true });
  }

  previewInterval(startSec, endSec) {
    const v = this.getVideo();
    if (!v || endSec <= startSec) return;
    if (this.previewTimer) clearInterval(this.previewTimer);
    v.currentTime = startSec;
    v.play().catch(() => {});
    this.previewTimer = setInterval(() => {
      if (v.currentTime >= endSec || v.ended) {
        v.pause();
        clearInterval(this.previewTimer);
        this.previewTimer = null;
      }
    }, 150);
  }

  async recordInterval(startSec, endSec, filename, cropMode = 'auto') {
    const v = this.getVideo();
    if (!v || endSec <= startSec) {
      return { ok: false, error: 'Set valid start and end times first.' };
    }
    if (this.intervalRecTimer) clearInterval(this.intervalRecTimer);
    v.currentTime = startSec;
    const res = await this.handleRecCommand(MESSAGE_TYPES.REC_START, { filename, cropMode });
    if (!res?.ok) return res || { ok: false, error: 'Recording could not start.' };
    v.play().catch(() => {});
    this.intervalRecTimer = setInterval(() => {
      if (v.currentTime >= endSec || v.ended) {
        clearInterval(this.intervalRecTimer);
        this.intervalRecTimer = null;
        v.pause();
        this.handleRecCommand(MESSAGE_TYPES.REC_STOP);
      }
    }, 200);
    return { ok: true };
  }

  bindEvents() {
    document.addEventListener('fullscreenchange', () => {
      this.panel?.reparent(this.getFullscreenHost());
    });
    window.addEventListener('yt-navigate-finish', () => {
      if (this.previewTimer) clearInterval(this.previewTimer);
      this.injectScissorsButton();
      this.panel?.onVideoChanged();
    });

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg?.type) return false;
      if (msg.type === MESSAGE_TYPES.TOGGLE_PANEL) {
        this.panel?.toggle();
        sendResponse({ ok: true });
      } else if (msg.type === MESSAGE_TYPES.MARK_START) {
        this.panel?.setStartFromCurrent();
        sendResponse({ ok: true });
      } else if (msg.type === MESSAGE_TYPES.MARK_END) {
        this.panel?.setEndFromCurrent();
        sendResponse({ ok: true });
      } else if (msg.type === MESSAGE_TYPES.GET_VIDEO_STATE) {
        const v = this.getVideo();
        sendResponse({
          currentTime: Number(v?.currentTime || 0),
          duration: Number.isFinite(v?.duration) ? v.duration : 0,
          title: this.getVideoTitle()
        });
      } else if (msg.type === MESSAGE_TYPES.GET_VIDEO_CROP_RECT) {
        sendResponse(getActiveVideoCropInfo(document, window));
      } else if (msg.type === MESSAGE_TYPES.REC_STATE_CHANGED) {
        const active = msg.state?.status === 'recording' || msg.state?.status === 'paused' || msg.state?.status === 'replay_active';
        this.isTabCapturing = active;
        this.panel?.setCaptureHidden(active);
        this.panel?.updateRecordingState(msg.state);
      } else if (msg.type === MESSAGE_TYPES.REC_MANUAL_PREVIEW) {
        this.panel?.openManualCropEditor(msg);
        sendResponse({ handled: true });
      } else if (msg.type === MESSAGE_TYPES.REC_EXPORT_ERROR) {
        this.panel?.showError(msg.error);
      }
      return false;
    });
  }

  sendSafe(message) {
    try {
      return chrome.runtime.sendMessage(message).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }
}

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.id) {
  const ctrl = new ClipSnapYouTubeController();
  ctrl.init().catch((err) => console.warn('[ClipSnap] Init error:', err));
}
