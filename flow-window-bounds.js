'use strict';

// Window geometry only. The caller supplies the current display work area and
// the nearest-display lookup; persistence, Electron calls and errors remain
// with the window owner. Preserve the established rounding and fallback rules.
function defaultWindowBounds(workArea) {
  const width = Math.min(workArea.width, Math.max(720, Math.min(940, workArea.width - 40)));
  const height = Math.min(workArea.height, Math.max(500, Math.min(680, workArea.height - 40)));
  return {
    width,
    height,
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
  };
}

function clampWindowBounds(b, nearestWorkArea) {
  const width = Math.max(720, Math.round(Number(b.width) || 940));
  const height = Math.max(500, Math.round(Number(b.height) || 680));
  const center = { x: Math.round((b.x ?? 0) + width / 2), y: Math.round((b.y ?? 0) + height / 2) };
  const workArea = nearestWorkArea(center);
  const w = Math.min(width, workArea.width);
  const h = Math.min(height, workArea.height);
  const x = Math.min(Math.max(Math.round(b.x ?? workArea.x + workArea.width - w - 24), workArea.x), workArea.x + workArea.width - w);
  const y = Math.min(Math.max(Math.round(b.y ?? workArea.y + 70), workArea.y), workArea.y + workArea.height - h);
  return { x, y, width: w, height: h };
}

module.exports = { defaultWindowBounds, clampWindowBounds };
