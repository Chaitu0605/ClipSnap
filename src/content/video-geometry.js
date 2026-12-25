/**
 * Pure video geometry & active YouTube video detection utilities.
 * Calculates the actual rendered video content area inside the viewport,
 * accounting for object-fit (contain/cover/fill), letterboxing, browser zoom,
 * and viewport clipping.
 */

export function computeRenderedVideoRect({
  elementRect,
  videoWidth,
  videoHeight,
  viewportWidth,
  viewportHeight,
  objectFit = 'contain'
}) {
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  if (!elementRect || vw <= 0 || vh <= 0 || elementRect.width <= 0 || elementRect.height <= 0) {
    return {
      valid: false,
      cssRect: { left: 0, top: 0, width: 0, height: 0 },
      normRect: { x: 0, y: 0, w: 1, h: 1 }
    };
  }

  let contentLeft = elementRect.left;
  let contentTop = elementRect.top;
  let contentWidth = elementRect.width;
  let contentHeight = elementRect.height;

  const natW = Number(videoWidth) || 0;
  const natH = Number(videoHeight) || 0;

  if (natW > 0 && natH > 0) {
    const boxRatio = elementRect.width / elementRect.height;
    const vidRatio = natW / natH;
    const fit = String(objectFit || 'contain').toLowerCase();

    if (fit === 'contain' || fit === 'scale-down') {
      if (vidRatio > boxRatio) {
        // Letterboxed (black bars top/bottom)
        contentHeight = elementRect.width / vidRatio;
        contentTop = elementRect.top + (elementRect.height - contentHeight) / 2;
      } else if (vidRatio < boxRatio) {
        // Pillarboxed (black bars left/right)
        contentWidth = elementRect.height * vidRatio;
        contentLeft = elementRect.left + (elementRect.width - contentWidth) / 2;
      }
      if (fit === 'scale-down' && natW < contentWidth && natH < contentHeight) {
        contentWidth = natW;
        contentHeight = natH;
        contentLeft = elementRect.left + (elementRect.width - contentWidth) / 2;
        contentTop = elementRect.top + (elementRect.height - contentHeight) / 2;
      }
    } else if (fit === 'none') {
      contentWidth = Math.min(elementRect.width, natW);
      contentHeight = Math.min(elementRect.height, natH);
      contentLeft = elementRect.left + (elementRect.width - contentWidth) / 2;
      contentTop = elementRect.top + (elementRect.height - contentHeight) / 2;
    }
    // 'cover' and 'fill' render across the entire elementRect (clipped to element bounds)
  }

  // Clamp to visible viewport
  const clampedLeft = Math.max(0, Math.min(vw, contentLeft));
  const clampedTop = Math.max(0, Math.min(vh, contentTop));
  const clampedRight = Math.max(clampedLeft, Math.min(vw, contentLeft + contentWidth));
  const clampedBottom = Math.max(clampedTop, Math.min(vh, contentTop + contentHeight));

  const visW = clampedRight - clampedLeft;
  const visH = clampedBottom - clampedTop;

  if (visW < 16 || visH < 16) {
    return {
      valid: false,
      cssRect: { left: 0, top: 0, width: 0, height: 0 },
      normRect: { x: 0, y: 0, w: 1, h: 1 }
    };
  }

  return {
    valid: true,
    cssRect: {
      left: Math.round(clampedLeft),
      top: Math.round(clampedTop),
      width: Math.round(visW),
      height: Math.round(visH)
    },
    normRect: {
      x: Number((clampedLeft / vw).toFixed(6)),
      y: Number((clampedTop / vh).toFixed(6)),
      w: Number((visW / vw).toFixed(6)),
      h: Number((visH / vh).toFixed(6))
    },
    videoWidth: natW,
    videoHeight: natH,
    viewportWidth: vw,
    viewportHeight: vh
  };
}

export function findActiveYouTubeVideo(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return null;
  const candidates = [
    doc.querySelector('#movie_player video'),
    doc.querySelector('ytd-reel-video-renderer[is-active] video'),
    doc.querySelector('#shorts-player video'),
    doc.querySelector('#movie_player video.html5-main-video'),
    doc.querySelector('video.html5-main-video'),
    ...Array.from(doc.querySelectorAll('video'))
  ].filter(Boolean);

  for (const v of candidates) {
    const r = v.getBoundingClientRect();
    if (r.width >= 32 && r.height >= 32 && v.readyState >= 1) {
      return v;
    }
  }
  return candidates[0] || null;
}

export function getActiveVideoCropInfo(doc = typeof document !== 'undefined' ? document : null, win = typeof window !== 'undefined' ? window : null) {
  const video = findActiveYouTubeVideo(doc);
  if (!video || !win) {
    return { valid: false, normRect: { x: 0, y: 0, w: 1, h: 1 }, canCaptureStream: false };
  }
  const rect = video.getBoundingClientRect();
  const style = win.getComputedStyle(video);
  const geom = computeRenderedVideoRect({
    elementRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    viewportWidth: win.innerWidth,
    viewportHeight: win.innerHeight,
    objectFit: style?.objectFit || 'contain'
  });

  const hasCaptureFn = typeof video.captureStream === 'function' || typeof video.mozCaptureStream === 'function';
  const isProtected = Boolean(video.mediaKeys);
  const canCaptureStream = Boolean(geom.valid && hasCaptureFn && !isProtected && video.readyState >= 2);

  return {
    ...geom,
    canCaptureStream,
    devicePixelRatio: Number(win.devicePixelRatio) || 1
  };
}
