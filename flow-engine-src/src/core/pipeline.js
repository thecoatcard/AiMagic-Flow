// Recovered from AiMagic-Flow/flow-dist/flow-engine.js (sha256 fa60fb52...c998e), bundle lines 41029-41106.
// Flow shares the cleanup instructions between the live and HTTP paths.
// @ts-nocheck
import { buildUserMessage, TRANSLITERATE_PROMPT, buildSystemPrompt } from "./prompt";
import { classifyError } from "./errors";
import { guardOutput, stripNoiseTags } from "./guard";
import { detectCommand, splitTrailingEnter, segmentTranscript, joinSegments } from "./segments";
import { repairSentenceBoundary, resolveTimeBacktrack } from "./backtrack";
import { resolveTone } from "./config";
import { isClearAlready } from "./fastpath";
import { markdownToPlain, hasMarkup, markdownToHtml, escapeHtml } from "./format";

var DEVANAGARI2 = /[ऀ-ॿ]/;
function cleanupTimeoutMs(text, translating = false) {
  return (translating ? 8e3 : 6e3) + Math.min(1e4, text.length * 4);
}
// The instruction the cleanup model gets, or null when cleanup is off. Shared by the gateway-side cleanup
// (sent with the end of the audio) and the fallback request, so both give the same result.
function cleanupSystemFor(config, appId, context, availableFinal = "") {
  const effective = config.cleanupLevel === "none" && config.outputLanguage ? { ...config, cleanupLevel: "light" } : config;
  if (effective.cleanupLevel === "none") return null;
  const tone = resolveTone(effective, appId);
  // If additional words arrive after audio_end the HTTP path can still clean them.
  if (availableFinal) {
    if (detectCommand(availableFinal) || splitTrailingEnter(availableFinal).enter ||
        isClearAlready(availableFinal, effective, tone)) return null;
    const segments = segmentTranscript(availableFinal, effective.snippets);
    if (segments.length !== 1 || segments[0].kind !== "text") return null;
  }
  return buildSystemPrompt(effective, tone, context);
}
function inlineCleanup(result, system) {
  if (!system) return;
  if (result.cleanupTimedOut) return { system, source: result.text, timedOut: true };
  if (result.cleaned) return { ...result.cleaned, system };
}
async function cleanOne(text, system, o) {
  // The gateway may already have cleaned this exact text with this exact instruction while it transcribed.
  const fromGateway = o.serverCleaned;
  const sameRequest = fromGateway && fromGateway.system === system && String(fromGateway.source).trim() === text.trim();
  if (sameRequest && fromGateway.timedOut && !o.config?.outputLanguage && !DEVANAGARI2.test(text)) {
    o.onError?.(new Error("Inline cleanup timed out"));
    return text.trim();
  }
  if (sameRequest && typeof fromGateway.text === "string") {
    try {
      const guarded = guardOutput(text, fromGateway.text);
      if (fromGateway.usage) o.onGatewayUsage?.(fromGateway.usage);
      return guarded.trim() || text.trim();
    } catch {
      // The output failed the checks: fall through to a normal request.
    }
  }
  const user = buildUserMessage(text);
  if (Buffer.byteLength(user) > 16 * 1024) {
    o.onError?.(new Error("Transcript exceeds the cleanup limit"));
    return text.trim();
  }
  const ctl = new AbortController();
  const signal = o.signal ? AbortSignal.any([o.signal, ctl.signal]) : ctl.signal;
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error("Transcript cleanup timed out");
      error.name = "TimeoutError";
      reject(error);
      ctl.abort(error);
    }, o.timeoutMs ?? cleanupTimeoutMs(text, !!o.config.outputLanguage));
  });
  const generate = async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        signal.throwIfAborted();
        return await o.client.generate(system, user, signal, { requireComplete: true });
      } catch (e2) {
        const transient = [408, 500, 502, 503, 504].includes(Number(e2?.status)) || classifyError(e2) === "network";
        if (o.client.handlesRetries || attempt === 1 || signal.aborted || !transient) throw e2;
      }
    }
  };
  try {
    const clean = guardOutput(text, await Promise.race([generate(), deadline]));
    return clean.trim() || text.trim();
  } catch (e2) {
    o.onError?.(e2);
    return text.trim();
  } finally {
    clearTimeout(timer);
  }
}
// Spoken breaks and snippets can produce many parts. Keep their ordering and
// avoid exhausting all four short-operation slots with one dictation.
async function mapSegments(segments, convert) {
  const out = [];
  let next = 0;
  async function worker() {
    while (next < segments.length) {
      const i = next++;
      out[i] = await convert(segments[i]);
    }
  }
  await Promise.all([worker(), worker()]);
  return out;
}
async function processTranscript(transcript, o) {
  transcript = stripNoiseTags(transcript);
  const command = detectCommand(transcript);
  if (command) return { kind: "command", command };
  const { text: spoken, enter } = splitTrailingEnter(transcript);
  const inserted = (text2, html2) => ({
    kind: "insert",
    text: text2,
    ...html2 ? { html: html2 } : {},
    ...enter ? { pressEnter: true } : {}
  });
  const config = o.config.cleanupLevel === "none" && o.config.outputLanguage ? { ...o.config, cleanupLevel: "light" } : o.config;
  const text = config.cleanupLevel === "none" ? spoken : repairSentenceBoundary(resolveTimeBacktrack(spoken));
  const segments = segmentTranscript(text, config.snippets);
  if (config.cleanupLevel === "none") {
    const wantsRoman = o.config.hindiOutput === "hinglish";
    const romanized = await mapSegments(segments, async (s2) =>
      wantsRoman && s2.kind === "text" && DEVANAGARI2.test(s2.text) ? { ...s2, text: await cleanOne(s2.text, TRANSLITERATE_PROMPT, o) } : s2);
    return inserted(joinSegments(romanized).trim());
  }
  const tone = resolveTone(config, o.appId);
  let system;
  const cleaned = await mapSegments(segments, async (segment) => {
    if (segment.kind !== "text" || isClearAlready(segment.text, config, tone)) return segment;
    system ??= buildSystemPrompt(config, tone, o.context);
    return { ...segment, text: await cleanOne(segment.text, system, o) };
  });
  if (!config.smartFormatting || tone === "code" || tone === "literal") return inserted(joinSegments(cleaned));
  const plain = joinSegments(cleaned.map((s2) => s2.kind === "text" ? { ...s2, text: markdownToPlain(s2.text) } : s2));
  if (!cleaned.some((s2) => s2.kind === "text" && hasMarkup(s2.text))) return inserted(plain);
  const html = joinSegments(
    cleaned.map(
      (s2) => s2.kind === "text" ? { ...s2, text: markdownToHtml(s2.text) } : { ...s2, text: (s2.kind === "literal" ? escapeHtml(s2.text) : s2.text).replace(/\n/g, "<br>") }
    )
  );
  return inserted(plain, html);
}

export { DEVANAGARI2, cleanupTimeoutMs, cleanupSystemFor, inlineCleanup, cleanOne, processTranscript };
