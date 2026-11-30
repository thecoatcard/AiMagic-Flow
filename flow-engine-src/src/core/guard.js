// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 22698-22717.
// The original source of this module is not in the workspace. De-bundled mechanically: only the import and export lines were added.
// @ts-nocheck
import { CleanupOutputError } from "./cleanup";

var PREFACE = /^\s*(sure|certainly|of course|here is|here's|here are|okay,|ok,|as an ai|i can't|i cannot|i'm sorry)\b/i;
var startsWithPreface = (text) => PREFACE.test(text);
var NOISE_TAG = /[[(]\s*(?:music|noise|silence|applause|laughter|laughs|coughing|coughs|cough|breathing|background noise|inaudible|unintelligible|static|sighs|clears throat|crosstalk)\s*[\])]/gi;
function stripNoiseTags(text) {
  return text.replace(NOISE_TAG, " ").replace(/ {2,}/g, " ").trim();
}
var words = (s2) => s2.split(/\s+/).filter(Boolean).length;
var wordChars = (s2) => (s2.match(/[\p{L}\p{N}]/gu) ?? []).length;
function guardOutput(raw, output) {
  let out = output.trim();
  const fence = /^```[a-z]*\n([\s\S]*?)\n?```$/i.exec(out);
  if (fence && !raw.includes("```")) out = fence[1].trim();
  const rawWords = words(raw);
  if (!out && rawWords >= 3 && wordChars(raw) >= 8) throw new CleanupOutputError("empty");
  if (PREFACE.test(out) && !PREFACE.test(raw)) throw new CleanupOutputError("assistant-preface");
  if (out.length > raw.length * 2 + 20) throw new CleanupOutputError("expanded");
  if (out && rawWords >= 12 && words(out) < rawWords * 0.35) throw new CleanupOutputError("shortened");
  return out;
}

export { PREFACE, startsWithPreface, NOISE_TAG, stripNoiseTags, words, wordChars, guardOutput };
