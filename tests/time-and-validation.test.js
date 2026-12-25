import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  addHistoryEntry,
  clearHistory,
  getHistory,
  getSettings,
  resetMemoryStorageForTests,
  saveSettings
} from '../src/shared/storage.js';
import {
  computeDuration,
  formatTime,
  isLocalBackendUrl,
  parseTime,
  sanitizeFilename
} from '../src/shared/time.js';

describe('ClipSnap shared utilities', () => {
  beforeEach(() => resetMemoryStorageForTests());

  it('formats and parses timestamps accurately', () => {
    assert.equal(formatTime(0), '00:00:00');
    assert.equal(formatTime(75), '00:01:15');
    assert.equal(formatTime(3661), '01:01:01');
    assert.equal(parseTime('01:15'), 75);
    assert.equal(parseTime('01:01:01'), 3661);
    assert.equal(parseTime('42.5'), 42.5);
    assert.equal(parseTime('01:99'), null);
    assert.equal(computeDuration(10, 25), 15);
    assert.equal(computeDuration(25, 10), 0);
  });

  it('sanitizes filenames and restricts backend URLs to localhost', () => {
    assert.equal(sanitizeFilename('../evil:clip?.mp4', 'mp4'), 'evil_clip_.mp4');
    assert.equal(sanitizeFilename('podcast clip', 'mp3'), 'podcast clip.mp3');
    assert.equal(isLocalBackendUrl('http://127.0.0.1:8766'), true);
    assert.equal(isLocalBackendUrl('http://localhost:8766'), true);
    assert.equal(isLocalBackendUrl('https://evil.example.com'), false);
  });

  it('persists settings and download history', async () => {
    const s = await getSettings();
    assert.equal(s.backendUrl, 'http://127.0.0.1:8766');
    assert.equal(s.replayBufferEnabled, false);

    await saveSettings({ defaultAspect: '9:16', defaultQuality: '720p' });
    assert.equal((await getSettings()).defaultAspect, '9:16');

    await addHistoryEntry({ filename: 'demo.mp4', format: 'mp4', durationSec: 12, mode: 'clip', aspect: '9:16' });
    assert.equal((await getHistory()).length, 1);
    await clearHistory();
    assert.equal((await getHistory()).length, 0);
  });
});
