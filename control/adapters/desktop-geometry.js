'use strict';

// Pure rectangle, monitor and DPI math for desktop control. All values are physical pixels in virtual
// screen space (negative x or y is normal for monitors left of or above the primary one).
// A rect is { x, y, width, height }. A monitor is { id, bounds: rect, dpi }.

const num = (v) => (Number.isFinite(v) ? v : 0);
const rectOk = (r) => !!r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.width > 0 && r.height > 0;

function rectEquals(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function intersect(a, b) {
  if (!rectOk(a) || !rectOk(b)) return null;
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.width, b.x + b.width);
  const bt = Math.min(a.y + a.height, b.y + b.height);
  if (r <= x || bt <= y) return null;
  return { x, y, width: r - x, height: bt - y };
}

function containsPoint(r, p) {
  return rectOk(r) && !!p && p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

function center(r) {
  return { x: Math.floor(r.x + r.width / 2), y: Math.floor(r.y + r.height / 2) };
}

function monitorsOf(list) {
  return (Array.isArray(list) ? list : []).filter((m) => m && rectOk(m.bounds));
}

// Share of the window that is on any monitor, 0 to 1. Monitors never overlap, so areas add up.
function visibleFraction(win, monitors) {
  if (!rectOk(win)) return 0;
  let seen = 0;
  for (const m of monitorsOf(monitors)) {
    const i = intersect(win, m.bounds);
    if (i) seen += i.width * i.height;
  }
  return Math.min(1, seen / (win.width * win.height));
}

function monitorAt(p, monitors) {
  return monitorsOf(monitors).find((m) => containsPoint(m.bounds, p)) || null;
}

// Monitors that the window touches.
function monitorsTouching(win, monitors) {
  return monitorsOf(monitors).filter((m) => intersect(win, m.bounds));
}

// A window straddling monitors with different scaling has no single scale, so input is refused.
function spansMixedDpi(win, monitors) {
  const dpis = new Set(monitorsTouching(win, monitors).map((m) => m.dpi));
  return dpis.size > 1;
}

function toWindowRelative(rect, win) {
  return { x: Math.round(rect.x - win.x), y: Math.round(rect.y - win.y), width: Math.round(rect.width), height: Math.round(rect.height) };
}

// A point in a (possibly downscaled) window image to a screen point. The image covers the whole window.
function imagePointToScreen(p, win, image) {
  if (!rectOk(win) || !image || !(image.width > 0) || !(image.height > 0)) return null;
  return {
    x: Math.round(win.x + (num(p.x) * win.width) / image.width),
    y: Math.round(win.y + (num(p.y) * win.height) / image.height),
  };
}

function scaleOf(dpi) {
  return dpi > 0 ? dpi / 96 : 1;
}

// Device independent size to physical pixels at a given DPI.
function dipToPhysical(v, dpi) {
  return Math.round(num(v) * scaleOf(dpi));
}

/**
 * Checks that a screen point may receive pointer input.
 * ctx: { window: rect, monitors, dpi, expectedDpi }
 * Returns { ok: true } or { ok: false, reason }.
 */
function validatePoint(p, ctx = {}) {
  const win = ctx.window;
  if (!rectOk(win)) return { ok: false, reason: 'no_window' };
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return { ok: false, reason: 'bad_point' };
  if (!containsPoint(win, p)) return { ok: false, reason: 'outside_window' };
  const mon = monitorAt(p, ctx.monitors);
  if (!mon) return { ok: false, reason: 'off_screen' };
  if (spansMixedDpi(win, ctx.monitors)) return { ok: false, reason: 'mixed_dpi' };
  if (Number.isFinite(ctx.expectedDpi) && mon.dpi !== ctx.expectedDpi) return { ok: false, reason: 'dpi_changed' };
  return { ok: true, monitor: mon.id };
}

/** The window must be mostly on screen to be controlled. */
function validateWindow(win, monitors, { minVisible = 0.5 } = {}) {
  if (!rectOk(win)) return { ok: false, reason: 'no_window' };
  if (visibleFraction(win, monitors) < minVisible) return { ok: false, reason: 'off_screen' };
  if (spansMixedDpi(win, monitors)) return { ok: false, reason: 'mixed_dpi' };
  return { ok: true };
}

module.exports = {
  rectOk, rectEquals, intersect, containsPoint, center, visibleFraction, monitorAt, monitorsTouching,
  spansMixedDpi, toWindowRelative, imagePointToScreen, scaleOf, dipToPhysical, validatePoint, validateWindow,
};
