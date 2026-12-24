'use strict';

// Shared quality methodology for the trusted chat policy and validated file
// planners. This is not a tool declaration and never supersedes a route schema.
const ARTIFACT_QUALITY_GUIDANCE = [
  'DELIVERABLE QUALITY: Infer the audience, task, required outputs and depth; separate input sources from requested outputs. Preserve explicit format, counts, order, content, palette and exclusions. For complex work plan independent sections around a common brief before synthesis; reuse verified facts, avoid gaps and repetition.',
  'CONTENT METHOD: Use a structure suited to the task (learning progression, decision and rationale, analysis with evidence, or practical steps). Explain why and how; include concrete useful examples, tradeoffs or next actions where relevant. Label illustrative examples and assumptions; no filler, placeholder sections, invented citations, or unverified claims.',
  'DESIGN METHOD: Select a coherent topic- and audience-appropriate hierarchy, theme, typography, spacing and meaningful visuals. Honor user colors within renderer support; avoid a default palette or decoration that obscures information. Keep readable contrast, legible labels, consistent alignment and sufficient room. Use native editable structures when available.',
  'QUALITY GATE: Check exact requested counts, coverage, internal consistency, data types, totals, schema and visual fit before returning the plan. Preserve complete content and source limitations. Only the runtime can confirm render, validation, publication or action success; report partial/unsupported features precisely.'
].join(' ');
module.exports={ARTIFACT_QUALITY_GUIDANCE};
