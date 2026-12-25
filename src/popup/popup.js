import { MESSAGE_TYPES } from '../shared/constants.js';
import { clearHistory, getHistory, getSettings, saveSettings } from '../shared/storage.js';
import { formatTime } from '../shared/time.js';

const $ = (id) => document.getElementById(id);
let recState = { status: 'idle', startedAt: 0, pausedAccumMs: 0, pausedAt: 0 };
let tickTimer = null;
let toastTimer = null;

function toast(msg, durationMs = 2200) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), durationMs);
}

function renderRecState(state) {
  recState = state || { status: 'idle' };
  const live = recState.status === 'recording';
  const paused = recState.status === 'paused';
  const replay = recState.status === 'replay_active';

  const pill = $('rec-pill');
  pill.textContent = live ? 'REC' : paused ? 'PAUSED' : replay ? '30s BUF' : 'Idle';
  pill.classList.toggle('live', live);

  $('btn-rec-start').classList.toggle('hidden', live || paused || replay);
  $('btn-rec-pause').classList.toggle('hidden', !live);
  $('btn-rec-resume').classList.toggle('hidden', !paused);
  $('btn-rec-stop').classList.toggle('hidden', !live && !paused && !replay);

  if (tickTimer) clearInterval(tickTimer);
  if (live || replay) tickTimer = setInterval(tick, 250);
  tick();
}

function tick() {
  if (recState.status === 'idle') {
    $('rec-timer').textContent = '00:00:00';
    return;
  }
  const ref = recState.status === 'paused' ? recState.pausedAt : Date.now();
  const sec = Math.max(0, (ref - recState.startedAt - (recState.pausedAccumMs || 0)) / 1000);
  $('rec-timer').textContent = formatTime(sec);
}

async function refreshHistory() {
  const list = await getHistory();
  const wrap = $('history-list');
  wrap.textContent = '';
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'hint';
    empty.textContent = 'No saved clips or recordings yet.';
    wrap.appendChild(empty);
    return;
  }
  for (const item of list) {
    const div = document.createElement('div');
    div.className = 'hist-item';
    const name = document.createElement('div');
    name.className = 'hist-name';
    name.textContent = item.filename;
    const meta = document.createElement('div');
    meta.className = 'hist-meta';
    meta.textContent = `${item.mode.toUpperCase()} · ${item.format.toUpperCase()} · ${formatTime(item.durationSec)} · ${item.aspect}`;
    div.append(name, meta);
    wrap.appendChild(div);
  }
}

async function checkBackend() {
  $('backend-status').textContent = 'Checking…';
  const res = await chrome.runtime.sendMessage({
    type: MESSAGE_TYPES.BACKEND_HEALTH,
    endpoint: $('set-backend-url').value.trim()
  }).catch(() => null);

  if (res?.ok) {
    $('backend-status').textContent = res.ffmpeg_available
      ? 'Online · FFmpeg ready'
      : 'Online · FFmpeg missing';
  } else {
    $('backend-status').textContent = res?.error || 'Offline';
  }
}

async function init() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === btn));
      document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === `panel-${btn.dataset.tab}`));
    });
  });

  const s = await getSettings();
  $('set-format').value = s.defaultFormat;
  $('set-quality').value = s.defaultQuality;
  $('set-aspect').value = s.defaultAspect;
  $('set-crop-mode').value = s.defaultCropMode || 'auto';
  $('set-compression').value = s.defaultCompression;
  $('set-countdown').value = String(s.countdownSeconds);
  $('set-backend-url').value = s.backendUrl;
  $('set-backend-token').value = s.backendToken;

  const statusResp = await chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_STATUS }).catch(() => null);
  renderRecState(statusResp?.state);
  await Promise.all([refreshHistory(), checkBackend()]);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === MESSAGE_TYPES.REC_STATE_CHANGED) renderRecState(msg.state);
    if (msg?.type === MESSAGE_TYPES.REC_EXPORT_ERROR && msg.error) toast(msg.error, 5000);
  });

  $('btn-rec-start').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_START });
    if (!res?.ok) toast(res?.error || 'Could not start', 4000);
  });
  $('btn-rec-pause').addEventListener('click', () => chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_PAUSE }));
  $('btn-rec-resume').addEventListener('click', () => chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_RESUME }));
  $('btn-rec-stop').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: MESSAGE_TYPES.REC_STOP });
    if (res && !res.ok && res.error) toast(res.error, 5000);
    await refreshHistory();
  });

  $('btn-open-panel').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.TOGGLE_PANEL }).catch(() => toast('Open a YouTube video tab first'));
  });

  $('btn-check-backend').addEventListener('click', checkBackend);
  $('btn-clear-history').addEventListener('click', async () => {
    await clearHistory();
    await refreshHistory();
    toast('History cleared');
  });

  $('btn-save-settings').addEventListener('click', async () => {
    await saveSettings({
      defaultFormat: $('set-format').value,
      defaultQuality: $('set-quality').value,
      defaultAspect: $('set-aspect').value,
      defaultCropMode: $('set-crop-mode').value,
      defaultCompression: $('set-compression').value,
      countdownSeconds: Number($('set-countdown').value) || 0,
      backendUrl: $('set-backend-url').value.trim() || 'http://127.0.0.1:8766',
      backendToken: $('set-backend-token').value.trim()
    });
    toast('Settings saved');
    checkBackend();
  });
}

init();
