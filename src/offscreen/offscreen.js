/**
 * ClipSnap Offscreen Document — real MediaRecorder + AudioContext passthrough + Canvas Cropping.
 *
 * Capabilities:
 * - Captures current tab video & audio via streamId from chrome.tabCapture.getMediaStreamId()
 * - Crops video frames to the active YouTube video region via <canvas>.captureStream(30)
 *   when cropMode !== 'full_tab', preserving the original captured audio track
 * - Dynamically updates crop coordinates when window resizes/scrolls/mode changes
 * - Routes captured audio to AudioContext.destination so tab stays AUDIBLE while recording
 * - Verifies selected MIME type via MediaRecorder.isTypeSupported()
 * - Preserves initial EBML/Tracks segment & all chunks in chronological order
 * - Validates EBML signature (1A 45 DF A3) and uploads binary Blob via FormData to port 8766
 * - Supports Manual Crop Editor preview mode (returns job_id + previewUrl instead of auto-downloading)
 */

const EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];
const WEBM_CLUSTER_ID = [0x1f, 0x43, 0xb6, 0x75];
const REPLAY_WINDOW_MS = 38000;

let mediaStream = null;
let recorderStream = null;
let audioCtx = null;
let recorder = null;
let recordedChunks = [];
let mode = 'record'; // 'record' | 'replay'
let cropMode = 'auto'; // 'auto' | 'manual' | 'original' | '16:9' | '9:16' | '1:1' | 'full_tab'
let activeCropMeta = null; // { cssRect, viewportWidth, viewportHeight, videoWidth, videoHeight, devicePixelRatio }
let pendingFilename = 'clipsnap-recording';
let recordingStartedAt = 0;
let backendConfig = { backendUrl: 'http://127.0.0.1:8766', backendToken: '' };
let stopResolve = null;

// Canvas cropping state
let cropVideoEl = null;
let cropCanvas = null;
let cropCtx = null;
let cropDrawTimer = null;

// Rolling replay buffer state
let replayInitSegment = null;
let replayChunks = [];

const activeObjectUrls = new Set();

function pickMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
}

async function hasEbmlSignature(blob) {
  if (!blob || blob.size < 4) return false;
  const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  return (
    header[0] === EBML_SIGNATURE[0] &&
    header[1] === EBML_SIGNATURE[1] &&
    header[2] === EBML_SIGNATURE[2] &&
    header[3] === EBML_SIGNATURE[3]
  );
}

async function extractWebmInitSegment(firstChunk) {
  const bytes = new Uint8Array(await firstChunk.arrayBuffer());
  const limit = bytes.length - 4;
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === WEBM_CLUSTER_ID[0] &&
      bytes[i + 1] === WEBM_CLUSTER_ID[1] &&
      bytes[i + 2] === WEBM_CLUSTER_ID[2] &&
      bytes[i + 3] === WEBM_CLUSTER_ID[3]
    ) {
      if (i > 0) {
        return new Blob([bytes.slice(0, i)], { type: 'video/webm' });
      }
      break;
    }
  }
  return firstChunk;
}

function stopCropPipeline() {
  if (cropDrawTimer) {
    clearInterval(cropDrawTimer);
    cropDrawTimer = null;
  }
  if (cropVideoEl) {
    cropVideoEl.pause();
    cropVideoEl.srcObject = null;
    cropVideoEl = null;
  }
  cropCanvas = null;
  cropCtx = null;
}

function cleanupStream() {
  stopCropPipeline();
  if (recorderStream && recorderStream !== mediaStream) {
    for (const track of recorderStream.getTracks()) track.stop();
  }
  recorderStream = null;
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) track.stop();
    mediaStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  recorder = null;
}

function reportExportError(error) {
  chrome.runtime.sendMessage({
    type: 'CLIPSNAP_REC_EXPORT_ERROR',
    error: String(error || 'Recording validation or export failed.')
  }).catch(() => {});
}

async function setupCroppedStream(rawStream, initialRect) {
  const videoEl = document.createElement('video');
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.srcObject = rawStream;
  await videoEl.play();

  // Wait briefly for videoWidth/videoHeight to populate
  for (let i = 0; i < 20 && (!videoEl.videoWidth || !videoEl.videoHeight); i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  const srcW = videoEl.videoWidth || 1280;
  const srcH = videoEl.videoHeight || 720;

  const rect = initialRect && initialRect.w > 0.02 && initialRect.h > 0.02
    ? initialRect
    : { x: 0, y: 0, w: 1, h: 1 };

  const outW = Math.max(2, Math.floor((srcW * rect.w) / 2) * 2);
  const outH = Math.max(2, Math.floor((srcH * rect.h) / 2) * 2);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { alpha: false });

  cropVideoEl = videoEl;
  cropCanvas = canvas;
  cropCtx = ctx;
  activeCropRect = rect;

  const drawFrame = () => {
    if (!cropVideoEl || !cropCtx || !cropCanvas) return;
    const vw = cropVideoEl.videoWidth || srcW;
    const vh = cropVideoEl.videoHeight || srcH;
    const r = activeCropRect || { x: 0, y: 0, w: 1, h: 1 };
    const sx = Math.max(0, Math.min(vw - 2, Math.round(vw * r.x)));
    const sy = Math.max(0, Math.min(vh - 2, Math.round(vh * r.y)));
    const sw = Math.max(2, Math.min(vw - sx, Math.round(vw * r.w)));
    const sh = Math.max(2, Math.min(vh - sy, Math.round(vh * r.h)));
    cropCtx.drawImage(cropVideoEl, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);
  };

  drawFrame();
  // Use setInterval at ~30fps because requestAnimationFrame is throttled in hidden offscreen documents
  cropDrawTimer = setInterval(drawFrame, 33);

  const canvasStream = canvas.captureStream(30);
  const combined = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...rawStream.getAudioTracks()
  ]);
  return combined;
}

async function validateAndExportToMp4(webmBlob, { filename, durationSec, exportMode, selectedCropMode }) {
  if (!webmBlob || webmBlob.size === 0) {
    throw new Error('Recorded WebM buffer is empty.');
  }
  if (!(await hasEbmlSignature(webmBlob))) {
    throw new Error('Recorded WebM is missing valid EBML header (1A 45 DF A3).');
  }

  const base = (backendConfig.backendUrl || 'http://127.0.0.1:8766').replace(/\/+$/, '');
  const token = (backendConfig.backendToken || '').trim();
  if (!token) {
    throw new Error('Backend auth token missing. Set it in ClipSnap popup → Settings to validate and export MP4.');
  }

  const baseName = String(filename || 'clipsnap-recording').replace(/\.[^.]+$/, '');
  const fd = new FormData();
  fd.append('file', webmBlob, `${baseName}.webm`);
  fd.append('mode', exportMode);
  fd.append('crop_mode', selectedCropMode || 'auto');
  if (activeCropMeta) {
    fd.append('crop_meta', JSON.stringify(activeCropMeta));
  }
  fd.append('filename', baseName);
  fd.append('output_format', 'mp4');
  fd.append('replay_seconds', '30');

  let res;
  try {
    res = await fetch(`${base}/recordings/export`, {
      method: 'POST',
      headers: { 'X-ClipSnap-Token': token },
      body: fd
    });
  } catch {
    throw new Error('ClipSnap backend (port 8766) is offline. Start backend to validate and export MP4.');
  }

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.detail || `Backend validation/export failed (HTTP ${res.status}).`);
  }

  const result = await res.json();

  // If Manual Crop mode, fallback needed, or cropped preview enabled, send preview to tab UI before saving
  if (selectedCropMode === 'manual' || result.needs_manual_crop || selectedCropMode !== 'full_tab') {
    const previewAck = await chrome.runtime.sendMessage({
      type: 'CLIPSNAP_REC_MANUAL_PREVIEW',
      jobId: result.job_id,
      filename: result.filename || `${baseName}.mp4`,
      downloadUrl: `${base}${result.download_url}`,
      width: result.width,
      height: result.height,
      originalWidth: result.original_width,
      originalHeight: result.original_height,
      cropApplied: result.crop_applied,
      durationSec: result.duration_sec || durationSec,
      needsManualCrop: Boolean(result.needs_manual_crop),
      croppedPreview: !result.needs_manual_crop && selectedCropMode !== 'manual'
    }).catch(() => null);
    if (previewAck?.handled) {
      return result;
    }
    if (result.needs_manual_crop) {
      throw new Error('Automatic video detection failed. Open a YouTube tab to use the Manual Crop Editor.');
    }
  }

  const dlRes = await fetch(`${base}${result.download_url}`, {
    headers: { 'X-ClipSnap-Token': token }
  });
  if (!dlRes.ok) {
    throw new Error(`Failed to fetch converted MP4 (HTTP ${dlRes.status}).`);
  }

  const mp4Blob = await dlRes.blob();
  if (!mp4Blob || mp4Blob.size === 0) {
    throw new Error('Converted MP4 file is empty.');
  }

  const blobUrl = URL.createObjectURL(mp4Blob);
  activeObjectUrls.add(blobUrl);

  const saveRes = await chrome.runtime.sendMessage({
    type: 'CLIPSNAP_OFFSCREEN_SAVE_BLOB',
    blobUrl,
    filename: result.filename || `${baseName}.mp4`,
    format: 'mp4',
    durationSec: result.duration_sec || durationSec,
    mode: exportMode
  });

  if (!saveRes?.ok) {
    URL.revokeObjectURL(blobUrl);
    activeObjectUrls.delete(blobUrl);
    throw new Error(saveRes?.error || 'Download failed.');
  }
  return result;
}

async function startCapture({
  streamId,
  filename,
  isReplay = false,
  cropMode: requestedCropMode = 'auto',
  cropMeta = null,
  backendUrl,
  backendToken
}) {
  if (recorder && recorder.state !== 'inactive') {
    return { ok: false, error: 'Recording already active.' };
  }

  mode = isReplay ? 'replay' : 'record';
  cropMode = requestedCropMode || 'auto';
  activeCropMeta = cropMeta;
  pendingFilename = filename || 'clipsnap-recording';
  if (backendUrl) backendConfig.backendUrl = backendUrl;
  if (typeof backendToken === 'string') backendConfig.backendToken = backendToken;

  recordedChunks = [];
  replayChunks = [];
  replayInitSegment = null;
  stopResolve = null;

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      },
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });
  } catch (err) {
    cleanupStream();
    return { ok: false, error: err?.message || 'Unable to capture tab media stream.' };
  }

  if (mediaStream.getVideoTracks().length === 0 || mediaStream.getAudioTracks().length === 0) {
    cleanupStream();
    return { ok: false, error: 'Tab capture did not provide both video and audio tracks.' };
  }

  // Keep tab audio audible to the user during recording
  try {
    audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(mediaStream);
    source.connect(audioCtx.destination);
  } catch {
    // Non-fatal; continue recording even if AudioContext blocked
  }

  // Record raw tab stream cleanly; backend FFmpeg performs exact pixel cropping using cropMeta
  recorderStream = mediaStream;

  const mimeType = pickMimeType();
  if (!mimeType || !MediaRecorder.isTypeSupported(mimeType)) {
    cleanupStream();
    return { ok: false, error: 'No supported WebM MediaRecorder MIME type found.' };
  }

  recorder = new MediaRecorder(recorderStream, { mimeType, videoBitsPerSecond: 6_000_000 });
  recordingStartedAt = Date.now();

  recorder.ondataavailable = (event) => {
    if (!event.data || event.data.size === 0) return;
    if (mode === 'replay') {
      const now = Date.now();
      if (!replayInitSegment) {
        replayInitSegment = extractWebmInitSegment(event.data);
      }
      replayChunks.push({ ts: now, data: event.data });
      const cutoff = now - REPLAY_WINDOW_MS;
      while (replayChunks.length > 0 && replayChunks[0].ts < cutoff) {
        replayChunks.shift();
      }
    } else {
      recordedChunks.push(event.data);
    }
  };

  recorder.onerror = (event) => {
    reportExportError(event?.error?.message || 'MediaRecorder error occurred.');
  };

  recorder.onstop = async () => {
    const durationSec = Math.max(1, Math.round((Date.now() - recordingStartedAt) / 1000));
    let result = { ok: true };
    try {
      if (mode === 'record') {
        if (recordedChunks.length === 0) {
          throw new Error('No recording chunks were captured.');
        }
        const blob = new Blob(recordedChunks, { type: 'video/webm' });
        await validateAndExportToMp4(blob, {
          filename: pendingFilename,
          durationSec,
          exportMode: 'record',
          selectedCropMode: cropMode
        });
      }
    } catch (err) {
      const msg = err?.message || 'Failed to validate or export recording.';
      reportExportError(msg);
      result = { ok: false, error: msg };
    } finally {
      recordedChunks = [];
      replayChunks = [];
      replayInitSegment = null;
      cleanupStream();
      if (stopResolve) {
        stopResolve(result);
        stopResolve = null;
      }
    }
  };

  recorder.start(1000);
  return { ok: true, mimeType };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg?.type) return false;

  if (msg.type === 'CLIPSNAP_OFFSCREEN_START') {
    startCapture(msg).then(sendResponse);
    return true;
  }

  if (msg.type === 'CLIPSNAP_OFFSCREEN_CROP_UPDATE') {
    if (msg.cropMeta && msg.cropMeta.cssRect) {
      activeCropMeta = msg.cropMeta;
    }
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CLIPSNAP_OFFSCREEN_PAUSE') {
    if (recorder && recorder.state === 'recording') {
      recorder.pause();
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (msg.type === 'CLIPSNAP_OFFSCREEN_RESUME') {
    if (recorder && recorder.state === 'paused') {
      recorder.resume();
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false });
    }
    return false;
  }

  if (msg.type === 'CLIPSNAP_OFFSCREEN_STOP') {
    if (recorder && recorder.state !== 'inactive') {
      const donePromise = new Promise((resolve) => {
        stopResolve = resolve;
      });
      if (recorder.state === 'paused') {
        recorder.resume();
      }
      recorder.stop();
      donePromise.then(sendResponse);
      return true;
    }
    cleanupStream();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'CLIPSNAP_OFFSCREEN_REPLAY_SAVE') {
    if (mode !== 'replay' || !replayInitSegment || replayChunks.length === 0) {
      sendResponse({ ok: false, error: 'Replay buffer is empty.' });
      return false;
    }
    if (msg.backendUrl) backendConfig.backendUrl = msg.backendUrl;
    if (typeof msg.backendToken === 'string') backendConfig.backendToken = msg.backendToken;

    (async () => {
      try {
        const initSeg = await replayInitSegment;
        const snapshot = replayChunks.map((c) => c.data);
        const firstBytes = new Uint8Array(await snapshot[0].slice(0, 4).arrayBuffer());
        const startsWithEbml =
          firstBytes[0] === EBML_SIGNATURE[0] &&
          firstBytes[1] === EBML_SIGNATURE[1] &&
          firstBytes[2] === EBML_SIGNATURE[2] &&
          firstBytes[3] === EBML_SIGNATURE[3];
        const parts = startsWithEbml ? snapshot : [initSeg, ...snapshot];
        const blob = new Blob(parts, { type: 'video/webm' });
        await validateAndExportToMp4(blob, {
          filename: msg.filename || 'clipsnap-replay-30s',
          durationSec: Math.min(30, snapshot.length),
          exportMode: 'replay',
          selectedCropMode: msg.cropMode || cropMode
        });
        sendResponse({ ok: true });
      } catch (err) {
        const errMsg = err?.message || 'Replay export failed.';
        reportExportError(errMsg);
        sendResponse({ ok: false, error: errMsg });
      }
    })();
    return true;
  }

  if (msg.type === 'CLIPSNAP_OFFSCREEN_REVOKE_URL') {
    if (msg.blobUrl && activeObjectUrls.has(msg.blobUrl)) {
      URL.revokeObjectURL(msg.blobUrl);
      activeObjectUrls.delete(msg.blobUrl);
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
