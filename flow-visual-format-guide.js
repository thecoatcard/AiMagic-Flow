'use strict';
// Single model-facing contract shared by the installed Visual Explanations
// skill and main chat policy. Keep examples/schema inside renderer limits.
const {DIAGRAM_SPEC_GUIDANCE}=require('./chat-diagram-spec');
const VISUAL_FORMAT_GUIDANCE=[
 DIAGRAM_SPEC_GUIDANCE,
 'Quantitative data: use one chart fenced block with actual JSON keys type (bar, line, scatter, pie or donut), title, series:[{name,data}], labels (bar/line/pie/donut only), optional unit/subtitle/xLabel. Use 1-8 series, 1-200 finite values per series with aligned labels (max 40 characters each). Scatter data is [x,y] pairs of finite numbers. Pie/donut has exactly one nonnegative series with at least one positive value. Use exact verified values and sources; distinguish dates/units/estimates, never invent missing data.',
 'Only when graph JSON cannot faithfully express a spatial or cyclic design or a design beyond the structured palette roles: return a flow-svg fenced block with complete standalone XML SVG root xmlns="http://www.w3.org/2000/svg" and numeric viewBox width/height 1-4096. Use safe g/rect/circle/ellipse/line/polyline/polygon/path/text/tspan/title/desc only; numeric geometry, short labels, simple line weights, 4-100 font size, fill and stroke as none, hex or theme tokens ink/muted/edge/surface/border or primary, decision, storage, terminal, neutral with corresponding -border. Keep all elements inside the viewBox. No style/class, script/event handler, links, images, foreignObject, external resources, animation, filter, or executable HTML. Do not add unused markup.',
 'Prefer theme roles and readable layouts, honoring the user palette and orientation in the semantic schema first or safe XML path where required. Use Mermaid only for complex graphs/sequence or explicit Mermaid. Return one visual, not duplicate code or manual save directions. An image/diagram request is not a source-code request; show raw SVG code only when genuinely requested.'
].join(' ');
module.exports={VISUAL_FORMAT_GUIDANCE};
