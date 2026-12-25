/**
 * ClipSnap Floating Dark Panel (Shadow DOM isolated).
 * Palette: Background #10141C | Cards #1A202C | Accent #8B5CF6 | Recording #EF4444 | Text #F8FAFC
 *
 * Includes:
 * - Clip Mode: Start/End timestamps, [Set] from playback, draggable range timeline,
 *   Preview, authorized local media file upload -> FFmpeg backend (MP4/WebM/MP3/M4A,
 *   original/9:16/1:1 crop with adjustable X/Y, quality, compression, Cancel!),
 *   plus Record Selected Interval (real-time tabCapture).
 * - Record Mode: Countdown (0/3/5s), Start/Pause/Resume/Stop, live red duration timer,
 *   explicit opt-in 30s rolling Replay Buffer toggle & Save Last 30s button.
 */

import { MESSAGE_TYPES } from '../shared/constants.js';
import { getSettings } from '../shared/storage.js';
import { computeDuration, formatTime, isLocalBackendUrl, parseTime, sanitizeFilename } from '../shared/time.js';

const HOST_ID = 'clipsnap-panel-host';

const PANEL_CSS = `
  :host {
    all: initial;
    position: fixed;
    top: 72px;
    right: 22px;
    z-index: 2147483647;
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #F8FAFC;
  }
  .cs-shell {
    width: 316px;
    background: rgba(16, 20, 28, 0.94);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: 16px;
    box-shadow: 0 22px 48px rgba(0, 0, 0, 0.58);
    overflow: hidden;
    display: none;
    animation: csIn 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .cs-shell.open { display: block; }
  @keyframes csIn {
    from { opacity: 0; transform: translateY(-6px) scale(0.98); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .cs-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    cursor: grab;
  }
  .cs-brand { display: flex; align-items: center; gap: 7px; font-weight: 700; font-size: 13.5px; color: #F8FAFC; }
  .cs-scissors { color: #8B5CF6; font-size: 15px; }
  .cs-close {
    border: none; background: transparent; color: #94A3B8; cursor: pointer;
    width: 24px; height: 24px; border-radius: 6px; font-size: 15px;
  }
  .cs-close:hover { background: rgba(255,255,255,0.08); color: #F8FAFC; }
  .cs-body { padding: 11px 12px 12px; display: flex; flex-direction: column; gap: 9px; font-size: 12px; }
  .cs-tabs {
    display: grid; grid-template-columns: 1fr 1fr; gap: 4px;
    background: #1A202C; border: 1px solid rgba(255,255,255,0.07);
    border-radius: 9px; padding: 3px;
  }
  .cs-tab {
    border: none; background: transparent; color: #94A3B8; font-weight: 650;
    font-size: 11.5px; padding: 6px; border-radius: 7px; cursor: pointer; font-family: inherit;
  }
  .cs-tab.active { background: rgba(139, 92, 246, 0.22); color: #C4B5FD; }
  .cs-card {
    background: #1A202C; border: 1px solid rgba(255,255,255,0.07);
    border-radius: 10px; padding: 9px 10px; display: flex; flex-direction: column; gap: 7px;
  }
  .cs-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .cs-label { color: #94A3B8; font-size: 11px; font-weight: 600; min-width: 68px; }
  .cs-input, .cs-select {
    background: #10141C; border: 1px solid rgba(255,255,255,0.1); border-radius: 7px;
    color: #F8FAFC; padding: 5px 7px; font-size: 11.5px; font-family: inherit; outline: none; flex: 1;
  }
  .cs-input:focus, .cs-select:focus { border-color: #8B5CF6; }
  .cs-btn {
    border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.06);
    color: #F8FAFC; font-size: 11.5px; font-weight: 650; padding: 6px 10px;
    border-radius: 8px; cursor: pointer; font-family: inherit; transition: all 140ms ease;
  }
  .cs-btn:hover { background: rgba(139, 92, 246, 0.18); border-color: rgba(139, 92, 246, 0.45); }
  .cs-btn.primary { background: #8B5CF6; border-color: #8B5CF6; color: #FFFFFF; }
  .cs-btn.primary:hover { background: #7C3AED; }
  .cs-btn.rec { background: #EF4444; border-color: #EF4444; color: #FFFFFF; }
  .cs-btn.rec:hover { background: #DC2626; }
  .cs-btn.small { padding: 4px 8px; font-size: 10.5px; }
  .cs-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .cs-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
  .cs-range-wrap { position: relative; height: 22px; display: flex; align-items: center; }
  .cs-range-track {
    position: absolute; left: 0; right: 0; height: 5px;
    background: rgba(255,255,255,0.12); border-radius: 99px;
  }
  .cs-range-fill {
    position: absolute; height: 5px; background: #8B5CF6; border-radius: 99px;
  }
  .cs-range-wrap input[type="range"] {
    position: absolute; width: 100%; pointer-events: none;
    -webkit-appearance: none; appearance: none; background: transparent; margin: 0;
  }
  .cs-range-wrap input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none; pointer-events: auto; width: 12px; height: 12px;
    border-radius: 99px; background: #F8FAFC; border: 2px solid #8B5CF6; cursor: pointer;
  }
  .cs-status {
    font-size: 11px; color: #94A3B8; line-height: 1.35;
    padding: 5px 8px; border-radius: 7px; background: rgba(255,255,255,0.03);
  }
  .cs-status.err { color: #FCA5A5; background: rgba(239,68,68,0.12); }
  .cs-status.ok { color: #C4B5FD; background: rgba(139,92,246,0.14); }
  .cs-rec-timer {
    display: flex; align-items: center; justify-content: center; gap: 8px;
    font-size: 20px; font-weight: 750; font-variant-numeric: tabular-nums; padding: 6px 0;
  }
  .cs-dot { width: 10px; height: 10px; border-radius: 99px; background: #64748B; }
  .cs-dot.live { background: #EF4444; box-shadow: 0 0 12px rgba(239,68,68,0.85); animation: csPulse 1s infinite; }
  @keyframes csPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.4; } }
  .cs-progress { height: 5px; border-radius: 99px; background: rgba(255,255,255,0.1); overflow: hidden; display: none; }
  .cs-progress.show { display: block; }
  .cs-progress-bar { height: 100%; width: 40%; background: #8B5CF6; animation: csSlide 1.2s infinite ease-in-out; }
  @keyframes csSlide { 0% { transform: translateX(-100%); } 100% { transform: translateX(260%); } }
  .cs-hidden { display: none !important; }
  .cs-file-label { font-size: 10.5px; color: #94A3B8; }
  .cs-capture-hidden { opacity: 0 !important; pointer-events: none !important; }
  .cs-crop-modal {
    position: fixed; inset: 0; z-index: 2147483647;
    background: rgba(10, 14, 22, 0.92); backdrop-filter: blur(10px);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 20px; gap: 12px;
  }
  .cs-crop-card {
    background: #1A202C; border: 1px solid rgba(255,255,255,0.12);
    border-radius: 14px; padding: 14px; max-width: 760px; width: 100%;
    display: flex; flex-direction: column; gap: 10px;
    box-shadow: 0 24px 60px rgba(0,0,0,0.7);
  }
  .cs-crop-stage {
    position: relative; width: 100%; max-height: 62vh; background: #000;
    border-radius: 8px; overflow: hidden; display: flex; align-items: center; justify-content: center;
    user-select: none;
  }
  .cs-crop-stage video {
    display: block; max-width: 100%; max-height: 62vh; width: auto; height: auto;
  }
  .cs-crop-overlay {
    position: absolute; inset: 0; pointer-events: none; overflow: hidden;
  }
  .cs-crop-box {
    position: absolute; border: 2px solid #8B5CF6;
    box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.65);
    cursor: move; pointer-events: auto; box-sizing: border-box;
  }
  .cs-crop-handle {
    position: absolute; width: 11px; height: 11px; background: #F8FAFC;
    border: 2px solid #8B5CF6; border-radius: 3px;
  }
  .cs-crop-handle.nw { top: -6px; left: -6px; cursor: nwse-resize; }
  .cs-crop-handle.ne { top: -6px; right: -6px; cursor: nesw-resize; }
  .cs-crop-handle.sw { bottom: -6px; left: -6px; cursor: nesw-resize; }
  .cs-crop-handle.se { bottom: -6px; right: -6px; cursor: nwse-resize; }
`;

export class ClipSnapPanel {
  constructor({ settings, getVideoMeta, onPreview, onRecordInterval, onRecCommand, onJobComplete }) {
    this.settings = settings;
    this.getVideoMeta = getVideoMeta;
    this.onPreview = onPreview;
    this.onRecordInterval = onRecordInterval;
    this.onRecCommand = onRecCommand;
    this.onJobComplete = onJobComplete;

    this.host = null;
    this.shell = null;
    this.mode = 'clip';
    this.startSec = 0;
    this.endSec = 30;
    this.recState = { status: 'idle', startedAt: 0, pausedAccumMs: 0, pausedAt: 0 };
    this.timerInterval = null;
    this.activeJobId = null;
    this.selectedFile = null;
    this.drag = null;
  }

  mount(parent = document.body) {
    if (!this.host) {
      document.getElementById(HOST_ID)?.remove();
      this.host = document.createElement('div');
      this.host.id = HOST_ID;
      const shadow = this.host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = PANEL_CSS;

      this.shell = document.createElement('div');
      this.shell.className = 'cs-shell';
      this.shell.innerHTML = this._template();

      shadow.append(style, this.shell);
      this._bind(shadow);
    }
    parent.appendChild(this.host);
  }

  reparent(parent) {
    if (this.host && parent && this.host.parentElement !== parent) {
      parent.appendChild(this.host);
    }
  }

  toggle() {
    if (!this.shell) return;
    const isOpen = this.shell.classList.toggle('open');
    if (isOpen) {
      const meta = this.getVideoMeta();
      if (meta.duration > 0) {
        const dur = Math.floor(meta.duration);
        this.els.rangeStart.max = String(dur);
        this.els.rangeEnd.max = String(dur);
        if (this.endSec > dur || this.endSec === 30) this.endSec = Math.min(dur, Math.max(this.startSec + 15, 30));
      }
      if (!this.els.filename.value && meta.title) {
        this.els.filename.value = sanitizeFilename(meta.title, this.els.format.value).replace(/\.[^.]+$/, '');
      }
      this._syncTimeUI();
    }
  }

  onVideoChanged() {
    this.startSec = 0;
    this.endSec = 30;
    this.selectedFile = null;
    if (this.els?.filename) this.els.filename.value = '';
    this._syncTimeUI();
  }

  setStartFromCurrent() {
    const meta = this.getVideoMeta();
    this.startSec = Math.floor(meta.currentTime || 0);
    if (this.endSec <= this.startSec) this.endSec = this.startSec + 10;
    this._syncTimeUI();
  }

  setEndFromCurrent() {
    const meta = this.getVideoMeta();
    const t = Math.floor(meta.currentTime || 0);
    if (t > this.startSec) {
      this.endSec = t;
      this._syncTimeUI();
    } else {
      this._setStatus('End time must be after start time.', 'err');
    }
  }

  updateRecordingState(state) {
    this.recState = state || { status: 'idle' };
    if (!this.els) return;
    const live = this.recState.status === 'recording';
    const paused = this.recState.status === 'paused';
    const replay = this.recState.status === 'replay_active';

    this.els.recDot.classList.toggle('live', live || replay);
    this.els.btnRecStart.classList.toggle('cs-hidden', live || paused || replay);
    this.els.btnRecPause.classList.toggle('cs-hidden', !live);
    this.els.btnRecResume.classList.toggle('cs-hidden', !paused);
    this.els.btnRecStop.classList.toggle('cs-hidden', !live && !paused);
    this.els.btnReplaySave.disabled = !replay;
    this.els.chkReplay.checked = replay;

    if (this.timerInterval) clearInterval(this.timerInterval);
    if (live || replay) {
      this.timerInterval = setInterval(() => this._tickTimer(), 250);
    }
    this._tickTimer();
  }

  _tickTimer() {
    if (!this.els) return;
    if (this.recState.status === 'idle') {
      this.els.recTimer.textContent = '00:00:00';
      return;
    }
    const endRef = this.recState.status === 'paused' ? this.recState.pausedAt : Date.now();
    const sec = Math.max(0, (endRef - this.recState.startedAt - (this.recState.pausedAccumMs || 0)) / 1000);
    this.els.recTimer.textContent = formatTime(sec);
  }

  _template() {
    return `
      <div class="cs-header" id="cs-drag">
        <div class="cs-brand"><span class="cs-scissors">✂</span> ClipSnap</div>
        <button type="button" class="cs-close" id="cs-close" title="Close">×</button>
      </div>
      <div class="cs-body">
        <div class="cs-tabs">
          <button type="button" class="cs-tab active" data-mode="clip">Clip Mode</button>
          <button type="button" class="cs-tab" data-mode="record">Record Mode</button>
        </div>

        <div id="cs-clip-pane">
          <div class="cs-card">
            <div class="cs-row">
              <span class="cs-label">Start Time</span>
              <input class="cs-input" id="cs-start" value="00:00:00" />
              <button type="button" class="cs-btn small" id="cs-set-start">Set</button>
            </div>
            <div class="cs-row">
              <span class="cs-label">End Time</span>
              <input class="cs-input" id="cs-end" value="00:00:30" />
              <button type="button" class="cs-btn small" id="cs-set-end">Set</button>
            </div>
            <div class="cs-range-wrap">
              <div class="cs-range-track"></div>
              <div class="cs-range-fill" id="cs-range-fill"></div>
              <input type="range" id="cs-range-start" min="0" max="600" value="0" />
              <input type="range" id="cs-range-end" min="0" max="600" value="30" />
            </div>
            <div class="cs-row">
              <span class="cs-label">Duration</span>
              <strong id="cs-duration">00:00:30</strong>
            </div>
          </div>

          <div class="cs-card">
            <div class="cs-row">
              <span class="cs-label">Quality</span>
              <select class="cs-select" id="cs-quality">
                <option value="original">Original</option>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
                <option value="480p">480p</option>
              </select>
            </div>
            <div class="cs-row">
              <span class="cs-label">Format</span>
              <select class="cs-select" id="cs-format">
                <option value="mp4">MP4</option>
                <option value="webm">WebM</option>
                <option value="mp3">MP3 (Audio)</option>
                <option value="m4a">M4A (Audio)</option>
              </select>
            </div>
            <div class="cs-row">
              <span class="cs-label">Aspect</span>
              <select class="cs-select" id="cs-aspect">
                <option value="original">Original</option>
                <option value="9:16">Vertical 9:16</option>
                <option value="1:1">Square 1:1</option>
              </select>
            </div>
            <div class="cs-row cs-hidden" id="cs-crop-row">
              <span class="cs-label">Crop X</span>
              <input type="range" id="cs-crop-x" min="0" max="1" step="0.05" value="0.5" style="flex:1" />
            </div>
            <div class="cs-row">
              <span class="cs-label">Filename</span>
              <input class="cs-input" id="cs-filename" placeholder="my-clip" />
            </div>
            <div class="cs-row">
              <span class="cs-label">Source File</span>
              <input type="file" id="cs-file" accept="video/*,audio/*" style="font-size:10px;max-width:190px;color:#94A3B8" />
            </div>
            <div class="cs-file-label">Pick an authorized local file to trim/convert with FFmpeg, or record the selected interval below.</div>
          </div>

          <div class="cs-actions">
            <button type="button" class="cs-btn" id="cs-preview">Preview</button>
            <button type="button" class="cs-btn primary" id="cs-export">Export Clip</button>
          </div>
          <button type="button" class="cs-btn cs-hidden" id="cs-cancel-job" style="width:100%;margin-top:6px">Cancel Processing</button>
          <button type="button" class="cs-btn" id="cs-record-interval" style="width:100%;margin-top:6px">Record Interval (Live Tab)</button>
        </div>

        <div id="cs-record-pane" class="cs-hidden">
          <div class="cs-card">
            <div class="cs-rec-timer">
              <span class="cs-dot" id="cs-rec-dot"></span>
              <span id="cs-rec-timer">00:00:00</span>
            </div>
            <div class="cs-row">
              <span class="cs-label">Crop Mode</span>
              <select class="cs-select" id="cs-crop-mode">
                <option value="auto">Auto Video Only (Default)</option>
                <option value="manual">Manual Crop</option>
                <option value="original">Original Player</option>
                <option value="16:9">16:9 Landscape</option>
                <option value="9:16">9:16 Reels / Shorts</option>
                <option value="1:1">1:1 Square</option>
                <option value="full_tab">Full Tab</option>
              </select>
            </div>
            <div class="cs-row">
              <span class="cs-label">Countdown</span>
              <select class="cs-select" id="cs-countdown">
                <option value="0">Off</option>
                <option value="3" selected>3 seconds</option>
                <option value="5">5 seconds</option>
              </select>
            </div>
            <div class="cs-actions">
              <button type="button" class="cs-btn rec" id="cs-rec-start">Start Recording</button>
              <button type="button" class="cs-btn cs-hidden" id="cs-rec-pause">Pause</button>
              <button type="button" class="cs-btn primary cs-hidden" id="cs-rec-resume">Resume</button>
              <button type="button" class="cs-btn rec cs-hidden" id="cs-rec-stop">Stop &amp; Save</button>
            </div>
          </div>
          <div class="cs-card">
            <label class="cs-row" style="cursor:pointer">
              <span style="color:#F8FAFC;font-weight:600;font-size:11.5px">Last 30s Replay Buffer</span>
              <input type="checkbox" id="cs-replay-toggle" />
            </label>
            <button type="button" class="cs-btn primary" id="cs-replay-save" disabled>Save Last 30s</button>
            <div class="cs-file-label">Buffer stays strictly in memory only while explicitly enabled.</div>
          </div>
        </div>

        <div class="cs-progress" id="cs-progress"><div class="cs-progress-bar"></div></div>
        <div class="cs-status" id="cs-status">Ready · Authorized content only</div>
      </div>
      <div class="cs-crop-modal cs-hidden" id="cs-crop-modal">
        <div class="cs-crop-card">
          <div class="cs-row">
            <strong id="cs-crop-title" style="font-size:13px;color:#F8FAFC">Manual Crop Editor</strong>
            <span id="cs-crop-dims" style="font-size:11px;color:#94A3B8">0 × 0</span>
            <button type="button" class="cs-close" id="cs-crop-close" title="Close">×</button>
          </div>
          <div class="cs-crop-stage" id="cs-crop-stage">
            <video id="cs-crop-video" controls loop playsinline></video>
            <div class="cs-crop-overlay" id="cs-crop-overlay">
              <div class="cs-crop-box" id="cs-crop-box">
                <div class="cs-crop-handle nw" data-handle="nw"></div>
                <div class="cs-crop-handle ne" data-handle="ne"></div>
                <div class="cs-crop-handle sw" data-handle="sw"></div>
                <div class="cs-crop-handle se" data-handle="se"></div>
              </div>
            </div>
          </div>
          <div class="cs-row">
            <button type="button" class="cs-btn" id="cs-crop-reset">Reset</button>
            <button type="button" class="cs-btn" id="cs-crop-apply">Adjust Crop</button>
            <button type="button" class="cs-btn primary" id="cs-crop-export" style="flex:1">Export Cropped MP4</button>
          </div>
        </div>
      </div>
    `;
  }

  _bind(shadow) {
    const q = (id) => shadow.getElementById(id);
    this.els = {
      drag: q('cs-drag'),
      close: q('cs-close'),
      clipPane: q('cs-clip-pane'),
      recPane: q('cs-record-pane'),
      start: q('cs-start'),
      end: q('cs-end'),
      setStart: q('cs-set-start'),
      setEnd: q('cs-set-end'),
      rangeStart: q('cs-range-start'),
      rangeEnd: q('cs-range-end'),
      rangeFill: q('cs-range-fill'),
      duration: q('cs-duration'),
      quality: q('cs-quality'),
      format: q('cs-format'),
      aspect: q('cs-aspect'),
      cropRow: q('cs-crop-row'),
      cropX: q('cs-crop-x'),
      filename: q('cs-filename'),
      file: q('cs-file'),
      preview: q('cs-preview'),
      exportBtn: q('cs-export'),
      cancelJob: q('cs-cancel-job'),
      recInterval: q('cs-record-interval'),
      recDot: q('cs-rec-dot'),
      recTimer: q('cs-rec-timer'),
      cropMode: q('cs-crop-mode'),
      countdown: q('cs-countdown'),
      btnRecStart: q('cs-rec-start'),
      btnRecPause: q('cs-rec-pause'),
      btnRecResume: q('cs-rec-resume'),
      btnRecStop: q('cs-rec-stop'),
      chkReplay: q('cs-replay-toggle'),
      btnReplaySave: q('cs-replay-save'),
      progress: q('cs-progress'),
      status: q('cs-status'),
      cropModal: q('cs-crop-modal'),
      cropTitle: q('cs-crop-title'),
      cropStage: q('cs-crop-stage'),
      cropVideo: q('cs-crop-video'),
      cropOverlay: q('cs-crop-overlay'),
      cropBox: q('cs-crop-box'),
      cropDims: q('cs-crop-dims'),
      cropReset: q('cs-crop-reset'),
      cropApply: q('cs-crop-apply'),
      cropExport: q('cs-crop-export'),
      cropClose: q('cs-crop-close')
    };

    if (this.settings?.defaultCropMode && this.els.cropMode) {
      this.els.cropMode.value = this.settings.defaultCropMode;
    }

    this.els.close.addEventListener('click', () => this.shell.classList.remove('open'));
    shadow.querySelectorAll('.cs-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        shadow.querySelectorAll('.cs-tab').forEach((t) => t.classList.toggle('active', t === tab));
        this.mode = tab.dataset.mode;
        this.els.clipPane.classList.toggle('cs-hidden', this.mode !== 'clip');
        this.els.recPane.classList.toggle('cs-hidden', this.mode !== 'record');
      });
    });

    this.els.setStart.addEventListener('click', () => this.setStartFromCurrent());
    this.els.setEnd.addEventListener('click', () => this.setEndFromCurrent());
    this.els.start.addEventListener('change', () => {
      const p = parseTime(this.els.start.value);
      if (p !== null) { this.startSec = p; this._syncTimeUI(); }
    });
    this.els.end.addEventListener('change', () => {
      const p = parseTime(this.els.end.value);
      if (p !== null && p > this.startSec) { this.endSec = p; this._syncTimeUI(); }
    });
    this.els.rangeStart.addEventListener('input', () => {
      const v = Number(this.els.rangeStart.value);
      if (v < this.endSec) { this.startSec = v; this._syncTimeUI(); }
    });
    this.els.rangeEnd.addEventListener('input', () => {
      const v = Number(this.els.rangeEnd.value);
      if (v > this.startSec) { this.endSec = v; this._syncTimeUI(); }
    });
    this.els.aspect.addEventListener('change', () => {
      this.els.cropRow.classList.toggle('cs-hidden', this.els.aspect.value === 'original');
    });
    this.els.file.addEventListener('change', () => {
      this.selectedFile = this.els.file.files?.[0] || null;
      if (this.selectedFile) this._setStatus(`Loaded: ${this.selectedFile.name}`, 'ok');
    });

    this.els.preview.addEventListener('click', () => {
      if (computeDuration(this.startSec, this.endSec) <= 0) {
        this._setStatus('Set valid start and end times first.', 'err');
        return;
      }
      this.onPreview(this.startSec, this.endSec);
      this._setStatus(`Previewing ${formatTime(this.startSec)} → ${formatTime(this.endSec)}`, 'ok');
    });

    this.els.exportBtn.addEventListener('click', () => this._exportLocalFile());
    this.els.cancelJob.addEventListener('click', () => this._cancelActiveJob());
    this.els.recInterval.addEventListener('click', async () => {
      const fname = sanitizeFilename(this.els.filename.value || 'clipsnap-interval', 'mp4');
      const res = await this.onRecordInterval(this.startSec, this.endSec, fname, this.els.cropMode?.value || 'auto');
      this._setStatus(res?.ok ? 'Recording selected interval live…' : res?.error || 'Could not start recording.', res?.ok ? 'ok' : 'err');
    });

    this.els.btnRecStart.addEventListener('click', () => this._startWithCountdown());
    this.els.btnRecPause.addEventListener('click', () => this.onRecCommand(MESSAGE_TYPES.REC_PAUSE));
    this.els.btnRecResume.addEventListener('click', () => this.onRecCommand(MESSAGE_TYPES.REC_RESUME));
    this.els.btnRecStop.addEventListener('click', async () => {
      const res = await this.onRecCommand(MESSAGE_TYPES.REC_STOP);
      if (res && !res.ok && res.error) {
        this._setStatus(res.error, 'err');
      } else if (res?.ok) {
        this._setStatus('Recording validated and exported as MP4.', 'ok');
      }
    });

    this.els.chkReplay.addEventListener('change', async () => {
      if (this.els.chkReplay.checked) {
        const res = await this.onRecCommand(MESSAGE_TYPES.REPLAY_START, {
          filename: 'clipsnap-replay-30s.mp4',
          cropMode: this.els.cropMode?.value || 'auto'
        });
        this._setStatus(res?.ok ? '30s replay buffer active.' : res?.error || 'Could not start replay buffer.', res?.ok ? 'ok' : 'err');
      } else {
        await this.onRecCommand(MESSAGE_TYPES.REPLAY_STOP);
        this._setStatus('Replay buffer stopped and cleared.');
      }
    });
    this.els.btnReplaySave.addEventListener('click', async () => {
      const fname = sanitizeFilename(this.els.filename.value || 'clipsnap-replay-30s', 'webm');
      const res = await this.onRecCommand(MESSAGE_TYPES.REPLAY_SAVE, { filename: fname });
      this._setStatus(res?.ok ? `Saved ${fname}` : res?.error || 'Replay buffer empty.', res?.ok ? 'ok' : 'err');
    });

    // Drag header
    this.els.drag.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = this.host.getBoundingClientRect();
      this.drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
      this.els.drag.setPointerCapture?.(e.pointerId);
    });
    this.els.drag.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.host.style.left = `${Math.max(8, this.drag.ox + e.clientX - this.drag.sx)}px`;
      this.host.style.top = `${Math.max(8, this.drag.oy + e.clientY - this.drag.sy)}px`;
      this.host.style.right = 'auto';
    });
    this.els.drag.addEventListener('pointerup', () => { this.drag = null; });
    this._bindManualCropEvents();
  }

  setCaptureHidden(hidden) {
    if (!this.shell) return;
    const hide = Boolean(hidden && (this.els?.cropMode?.value || 'auto') !== 'full_tab');
    this.shell.classList.toggle('cs-capture-hidden', hide);
  }

  _bindManualCropEvents() {
    this.manualCropState = { jobId: null, filename: '', width: 0, height: 0, durationSec: 0, rect: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 }, previewUrl: null };
    let interaction = null;

    const syncBox = () => {
      const vid = this.els.cropVideo;
      const overlay = this.els.cropOverlay;
      const box = this.els.cropBox;
      const vr = vid.getBoundingClientRect();
      const sr = this.els.cropStage.getBoundingClientRect();
      if (vr.width > 0 && vr.height > 0) {
        overlay.style.left = `${vr.left - sr.left}px`;
        overlay.style.top = `${vr.top - sr.top}px`;
        overlay.style.width = `${vr.width}px`;
        overlay.style.height = `${vr.height}px`;
      }
      const r = this.manualCropState.rect;
      box.style.left = `${r.x * 100}%`;
      box.style.top = `${r.y * 100}%`;
      box.style.width = `${r.w * 100}%`;
      box.style.height = `${r.h * 100}%`;
      const pxW = Math.round((this.manualCropState.width || 0) * r.w);
      const pxH = Math.round((this.manualCropState.height || 0) * r.h);
      this.els.cropDims.textContent = `${pxW} × ${pxH}`;
    };

    this.els.cropVideo.addEventListener('loadedmetadata', syncBox);
    window.addEventListener('resize', () => {
      if (!this.els.cropModal.classList.contains('cs-hidden')) syncBox();
    });

    this.els.cropBox.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const handle = e.target?.dataset?.handle || 'move';
      const ov = this.els.cropOverlay.getBoundingClientRect();
      interaction = { handle, sx: e.clientX, sy: e.clientY, ov, startRect: { ...this.manualCropState.rect } };
      this.els.cropBox.setPointerCapture?.(e.pointerId);
    });

    this.els.cropBox.addEventListener('pointermove', (e) => {
      if (!interaction) return;
      const dx = (e.clientX - interaction.sx) / Math.max(1, interaction.ov.width);
      const dy = (e.clientY - interaction.sy) / Math.max(1, interaction.ov.height);
      const s = interaction.startRect;
      const r = { ...s };
      const minSize = 0.08;

      if (interaction.handle === 'move') {
        r.x = Math.max(0, Math.min(1 - s.w, s.x + dx));
        r.y = Math.max(0, Math.min(1 - s.h, s.y + dy));
      } else {
        if (interaction.handle.includes('w')) {
          const nx = Math.max(0, Math.min(s.x + s.w - minSize, s.x + dx));
          r.w = s.x + s.w - nx;
          r.x = nx;
        }
        if (interaction.handle.includes('e')) {
          r.w = Math.max(minSize, Math.min(1 - s.x, s.w + dx));
        }
        if (interaction.handle.includes('n')) {
          const ny = Math.max(0, Math.min(s.y + s.h - minSize, s.y + dy));
          r.h = s.y + s.h - ny;
          r.y = ny;
        }
        if (interaction.handle.includes('s')) {
          r.h = Math.max(minSize, Math.min(1 - s.y, s.h + dy));
        }
      }
      this.manualCropState.rect = r;
      syncBox();
    });

    this.els.cropBox.addEventListener('pointerup', () => { interaction = null; });
    this.els.cropReset.addEventListener('click', () => {
      this.manualCropState.rect = { x: 0, y: 0, w: 1, h: 1 };
      syncBox();
    });
    this.els.cropClose.addEventListener('click', () => this._closeManualCropEditor());
    this.els.cropApply.addEventListener('click', () => {
      this.manualCropState.croppedPreview = false;
      this.els.cropOverlay.classList.remove('cs-hidden');
      this.els.cropTitle.textContent = 'Manual Crop Editor';
      this.els.cropExport.textContent = 'Export Cropped MP4';
      syncBox();
    });
    this.els.cropExport.addEventListener('click', () => this._exportManualCrop());
    this._syncManualCropBox = syncBox;
  }

  async openManualCropEditor(meta) {
    try {
      const cfg = await getSettings();
      const token = (cfg.backendToken || '').trim();
      const res = await fetch(meta.downloadUrl, { headers: { 'X-ClipSnap-Token': token } });
      if (!res.ok) throw new Error('Unable to load recorded preview.');
      const blob = await res.blob();
      const previewUrl = URL.createObjectURL(blob);
      const isCroppedPreview = Boolean(meta.croppedPreview);
      this.manualCropState = {
        jobId: meta.jobId,
        filename: meta.filename || 'clipsnap-cropped.mp4',
        downloadUrl: meta.downloadUrl,
        width: meta.width || 1280,
        height: meta.height || 720,
        durationSec: meta.durationSec || 0,
        rect: { x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
        previewUrl,
        croppedPreview: isCroppedPreview
      };
      this.els.cropVideo.src = previewUrl;
      this.els.cropOverlay.classList.toggle('cs-hidden', isCroppedPreview);
      this.els.cropTitle.textContent = isCroppedPreview
        ? `Cropped Preview (${meta.width}×${meta.height})`
        : (meta.needsManualCrop ? 'Auto Crop Failed — Select Video Area' : 'Manual Crop Editor');
      this.els.cropDims.textContent = `${meta.width || 0} × ${meta.height || 0}`;
      this.els.cropExport.textContent = isCroppedPreview ? 'Save MP4' : 'Export Cropped MP4';
      this.els.cropModal.classList.remove('cs-hidden');
      if (!isCroppedPreview) {
        setTimeout(() => this._syncManualCropBox?.(), 100);
      }
    } catch (err) {
      this._setStatus(err?.message || 'Could not open Manual Crop Editor.', 'err');
    }
  }

  _closeManualCropEditor() {
    this.els.cropModal.classList.add('cs-hidden');
    this.els.cropVideo.pause();
    this.els.cropVideo.removeAttribute('src');
    if (this.manualCropState?.previewUrl) {
      URL.revokeObjectURL(this.manualCropState.previewUrl);
      this.manualCropState.previewUrl = null;
    }
  }

  async _exportManualCrop() {
    const st = this.manualCropState;
    if (!st?.jobId) return;
    const cfg = await getSettings();
    const base = (cfg.backendUrl || 'http://127.0.0.1:8766').replace(/\/+$/, '');
    const token = (cfg.backendToken || '').trim();
    this.els.cropExport.disabled = true;
    this.els.cropExport.textContent = st.croppedPreview ? 'Saving…' : 'Cropping & Exporting…';
    try {
      if (st.croppedPreview) {
        const a = document.createElement('a');
        a.href = st.previewUrl;
        a.download = st.filename;
        a.click();
        await this.onJobComplete?.({
          filename: st.filename,
          format: 'mp4',
          durationSec: st.durationSec,
          mode: 'record',
          aspect: 'auto'
        });
        this._closeManualCropEditor();
        this._setStatus(`Saved ${st.filename}`, 'ok');
        return;
      }
      const fd = new FormData();
      fd.append('job_id', st.jobId);
      fd.append('crop_x', String(st.rect.x));
      fd.append('crop_y', String(st.rect.y));
      fd.append('crop_w', String(st.rect.w));
      fd.append('crop_h', String(st.rect.h));
      fd.append('filename', st.filename.replace(/\.[^.]+$/, ''));

      const res = await fetch(`${base}/recordings/crop`, {
        method: 'POST',
        headers: { 'X-ClipSnap-Token': token },
        body: fd
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Crop failed (HTTP ${res.status})`);
      }
      const data = await res.json();
      const dl = await fetch(`${base}${data.download_url}`, { headers: { 'X-ClipSnap-Token': token } });
      const blob = await dl.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      await this.onJobComplete?.({
        filename: data.filename,
        format: 'mp4',
        durationSec: data.duration_sec || st.durationSec,
        mode: 'record',
        aspect: 'manual'
      });
      this._closeManualCropEditor();
      this._setStatus(`Exported ${data.filename}`, 'ok');
    } catch (err) {
      this._setStatus(err?.message || 'Manual crop export failed.', 'err');
    } finally {
      this.els.cropExport.disabled = false;
      this.els.cropExport.textContent = 'Export Cropped MP4';
    }
  }

  _syncTimeUI() {
    if (!this.els) return;
    this.els.start.value = formatTime(this.startSec);
    this.els.end.value = formatTime(this.endSec);
    this.els.duration.textContent = formatTime(computeDuration(this.startSec, this.endSec));
    const max = Math.max(1, Number(this.els.rangeEnd.max) || 600);
    this.els.rangeStart.value = String(Math.min(max, this.startSec));
    this.els.rangeEnd.value = String(Math.min(max, this.endSec));
    const leftPct = Math.min(100, (this.startSec / max) * 100);
    const widthPct = Math.max(0, Math.min(100 - leftPct, ((this.endSec - this.startSec) / max) * 100));
    this.els.rangeFill.style.left = `${leftPct}%`;
    this.els.rangeFill.style.width = `${widthPct}%`;
  }

  showError(text) {
    this._setStatus(text || 'Recording export failed.', 'err');
  }

  _setStatus(text, kind = '') {
    if (!this.els) return;
    this.els.status.textContent = text;
    this.els.status.className = `cs-status${kind ? ` ${kind}` : ''}`;
  }

  async _startWithCountdown() {
    const secs = Number(this.els.countdown.value) || 0;
    for (let i = secs; i >= 1; i--) {
      this._setStatus(`Recording starts in ${i}…`, 'ok');
      await new Promise((r) => setTimeout(r, 1000));
    }
    const fname = sanitizeFilename(this.els.filename.value || `clipsnap-${Date.now()}`, 'mp4');
    const cropMode = this.els.cropMode?.value || 'auto';
    const res = await this.onRecCommand(MESSAGE_TYPES.REC_START, { filename: fname, cropMode });
    this._setStatus(res?.ok ? `Recording (${cropMode})…` : res?.error || 'Unable to start recording.', res?.ok ? 'ok' : 'err');
  }

  async _exportLocalFile() {
    if (!this.selectedFile) {
      this._setStatus('Choose an authorized local file above, or click "Record Interval (Live Tab)".', 'err');
      return;
    }
    const dur = computeDuration(this.startSec, this.endSec);
    if (dur <= 0) {
      this._setStatus('End time must be greater than start time.', 'err');
      return;
    }

    const cfg = await getSettings();
    const base = (cfg.backendUrl || 'http://127.0.0.1:8766').replace(/\/+$/, '');
    if (!isLocalBackendUrl(base) || !cfg.backendToken) {
      this._setStatus('Set backend token in ClipSnap toolbar popup → Settings (port 8766).', 'err');
      return;
    }

    const fmt = this.els.format.value;
    const aspect = this.els.aspect.value;
    const fd = new FormData();
    fd.append('file', this.selectedFile);
    fd.append('start_sec', String(this.startSec));
    fd.append('end_sec', String(this.endSec));
    fd.append('output_format', fmt);
    fd.append('aspect', aspect);
    fd.append('quality', this.els.quality.value);
    fd.append('compression', cfg.defaultCompression || 'balanced');
    fd.append('crop_x', this.els.cropX.value);
    fd.append('crop_y', '0.5');
    fd.append('filename', this.els.filename.value || 'clipsnap-export');

    this.els.progress.classList.add('show');
    this.els.cancelJob.classList.remove('cs-hidden');
    this._setStatus('Uploading & processing via FFmpeg…', 'ok');

    try {
      const createRes = await fetch(`${base}/jobs`, {
        method: 'POST',
        headers: { 'X-ClipSnap-Token': cfg.backendToken },
        body: fd
      });
      if (!createRes.ok) {
        const err = await createRes.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${createRes.status}`);
      }
      const { job_id: jobId, filename } = await createRes.json();
      this.activeJobId = jobId;

      while (this.activeJobId === jobId) {
        await new Promise((r) => setTimeout(r, 900));
        const stRes = await fetch(`${base}/jobs/${jobId}`, {
          headers: { 'X-ClipSnap-Token': cfg.backendToken }
        });
        const st = await stRes.json();
        if (st.status === 'done') {
          const dl = await fetch(`${base}/jobs/${jobId}/download`, {
            headers: { 'X-ClipSnap-Token': cfg.backendToken }
          });
          const blob = await dl.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          await this.onJobComplete?.({ filename, format: fmt, durationSec: dur, mode: 'clip', aspect });
          this._setStatus(`Exported ${filename}`, 'ok');
          break;
        }
        if (st.status === 'failed' || st.status === 'cancelled') {
          throw new Error(st.error || `Job ${st.status}`);
        }
      }
    } catch (err) {
      this._setStatus(err?.message || 'Processing failed.', 'err');
    } finally {
      this.activeJobId = null;
      this.els.progress.classList.remove('show');
      this.els.cancelJob.classList.add('cs-hidden');
    }
  }

  async _cancelActiveJob() {
    if (!this.activeJobId) return;
    const cfg = await getSettings();
    const base = (cfg.backendUrl || 'http://127.0.0.1:8766').replace(/\/+$/, '');
    const id = this.activeJobId;
    this.activeJobId = null;
    await fetch(`${base}/jobs/${id}/cancel`, {
      method: 'POST',
      headers: { 'X-ClipSnap-Token': cfg.backendToken }
    }).catch(() => {});
    this.els.progress.classList.remove('show');
    this.els.cancelJob.classList.add('cs-hidden');
    this._setStatus('Processing cancelled.');
  }
}
