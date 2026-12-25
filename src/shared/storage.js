/**
 * Local storage wrapper (chrome.storage.local with Node test fallback).
 */

import { DEFAULT_SETTINGS, MAX_HISTORY_ITEMS, STORAGE_KEYS } from './constants.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    async get(keys) {
      const out = {};
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (map.has(k)) out[k] = structuredClone(map.get(k));
      }
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) map.set(k, structuredClone(v));
    }
  };
}

let fallbackStore = createMemoryStorage();

function getArea() {
  if (typeof globalThis.chrome !== 'undefined' && globalThis.chrome?.storage?.local) {
    return globalThis.chrome.storage.local;
  }
  return fallbackStore;
}

export function resetMemoryStorageForTests() {
  fallbackStore = createMemoryStorage();
}

export async function getSettings() {
  const res = await getArea().get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(res[STORAGE_KEYS.SETTINGS] || {}) };
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await getArea().set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function getHistory() {
  const res = await getArea().get(STORAGE_KEYS.HISTORY);
  return Array.isArray(res[STORAGE_KEYS.HISTORY]) ? res[STORAGE_KEYS.HISTORY] : [];
}

export async function addHistoryEntry(entry) {
  const list = await getHistory();
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    filename: entry.filename || 'clipsnap-export',
    format: entry.format || 'webm',
    durationSec: Number(entry.durationSec) || 0,
    mode: entry.mode || 'record', // 'clip' | 'record' | 'replay'
    aspect: entry.aspect || 'original',
    createdAt: Date.now()
  };
  const next = [record, ...list].slice(0, MAX_HISTORY_ITEMS);
  await getArea().set({ [STORAGE_KEYS.HISTORY]: next });
  return next;
}

export async function clearHistory() {
  await getArea().set({ [STORAGE_KEYS.HISTORY]: [] });
  return [];
}
