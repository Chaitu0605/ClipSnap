(async () => {
  try {
    if (globalThis.__CLIPSNAP_LOADED__) return;
    globalThis.__CLIPSNAP_LOADED__ = true;
    const url = chrome.runtime.getURL('src/content/content-main.js');
    await import(url);
  } catch (err) {
    console.warn('[ClipSnap] Content bootstrap failed:', err);
  }
})();
