'use strict';
// The renderer can suggest a basename and supply text; it can never choose the
// destination path or bypass the native, user-confirmed Save As dialog.
const path = require('node:path');
const { SaxesParser } = require('saxes');
const { isStandaloneSvgSource } = require('./svg-source-intent');
const MAX_ASSET_BYTES = 2 * 1024 * 1024;
const CODE_EXTENSIONS = new Set(['txt','js','jsx','ts','tsx','py','java','html','xml','css','scss','json','jsonc','yaml','yml','sql','sh','bash','zsh','ps1','c','cpp','cs','go','rs','php','rb','kt','swift','graphql','dockerfile','md']);
const SVG_NS='http://www.w3.org/2000/svg', XLINK_NS='http://www.w3.org/1999/xlink', XML_NS='http://www.w3.org/XML/1998/namespace', XMLNS_NS='http://www.w3.org/2000/xmlns/';
const SVG_ELEMENTS = new Set(('svg g defs path rect circle ellipse line polyline polygon text tspan textPath title desc marker clipPath mask linearGradient radialGradient stop pattern symbol use style filter feGaussianBlur feOffset feColorMatrix feBlend feComposite feFlood feMerge feMergeNode feDropShadow feComponentTransfer feFuncR feFuncG feFuncB feFuncA feMorphology feTurbulence feDisplacementMap feConvolveMatrix feDistantLight fePointLight feSpotLight feDiffuseLighting feSpecularLighting').split(' '));
const SVG_ATTRS = new Set(('id class name role tabindex style version width height x y x1 x2 y1 y2 cx cy r rx ry d points viewbox preserveaspectratio transform transform-origin fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit opacity color display visibility font-family font-size font-weight font-style font-variant text-anchor dominant-baseline alignment-baseline baseline-shift direction writing-mode rotate dx dy textlength lengthadjust letter-spacing word-spacing vector-effect paint-order shape-rendering text-rendering pointer-events overflow cursor clip-path clip-rule mask marker-start marker-mid marker-end markerwidth markerheight markerunits refx refy orient gradientunits gradienttransform spreadmethod fx fy fr offset stop-color stop-opacity patternunits patterncontentunits patterntransform clippathunits maskunits maskcontentunits filter filterunits primitiveunits in in2 result stddeviation type values mode operator k1 k2 k3 k4 flood-color flood-opacity color-interpolation color-interpolation-filters radius basefrequency numoctaves seed stitchtiles scale xchannelselector ychannelselector kernelmatrix order divisor bias targetx targety edgemode kernelunitlength preservealpha amplitude exponent intercept slope tablevalues surfaceScale diffuseconstant specularconstant specularexponent limitingconeangle azimuth elevation pointsatx pointsaty pointsatz lighting-color startoffset method spacing side').toLowerCase().split(' '));
const CSS_FUNCTIONS = new Set(['rgb','rgba','hsl','hsla','hwb','lab','lch','oklab','oklch','color','color-mix','calc','min','max','clamp','var','translate','translatex','translatey','rotate','rotatex','rotatey','scale','scalex','scaley','matrix','skew','skewx','skewy','drop-shadow','blur','brightness','contrast','grayscale','hue-rotate','invert','opacity','saturate','sepia','linear-gradient','radial-gradient','repeating-linear-gradient','repeating-radial-gradient','cubic-bezier','steps','not','is','where','nth-child','nth-of-type']);
const LOCAL_REF = /^#[A-Za-z0-9_.:-]+$/;
const URL_ATTRS = new Set(['fill','stroke','filter','clip-path','mask','marker-start','marker-mid','marker-end','cursor']);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[ .]|$)/i;

function validCss(css) {
  // Reject escape sequences, at-rules and obfuscated resource syntax. XML entities
  // have already been decoded by the strict XML parser. Only literal local fragment URLs may survive.
  if (typeof css !== 'string' || CONTROL.test(css) || /\\/.test(css)) return false;
  let clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  if (/\/\*|\*\//.test(clean)) return false;
  // Mermaid emits inert built-in keyframe definitions even for static diagrams.
  // All other at-rules, including imports and font faces, stay forbidden.
  clean=clean.replace(/@(?:-webkit-)?keyframes\s+[A-Za-z_][A-Za-z0-9_-]*\s*(?=\{)/gi,'');
  if (clean.includes('@')) return false;
  clean = clean.replace(/\burl\(\s*(?:"(#[A-Za-z0-9_.:-]+)"|'(#[A-Za-z0-9_.:-]+)'|(#[A-Za-z0-9_.:-]+))\s*\)/gi, 'none');
  if (/\burl\s*\(|(?:https?|file|data|javascript|vbscript|blob|ftp):|\/\//i.test(clean)) return false;
  // No other resource-capable CSS functions (image-set, image, paint, etc.).
  // The known static SVG text/shape/selector functions do not perform any fetch.
  for (const match of clean.matchAll(/([A-Za-z][A-Za-z0-9_-]*)\s*\(/g)) {
    if (!CSS_FUNCTIONS.has(match[1].toLowerCase())) return false;
  }
  return true;
}

function validateSvg(content) {
  if (typeof content !== 'string' || !content.trim() || Buffer.byteLength(content,'utf8') > MAX_ASSET_BYTES || CONTROL.test(content)) return false;
  let nodes=0, root=false, failed=false;
  const stack=[];
  const fail=()=>{ failed=true; throw new Error('Unsafe SVG'); };
  // The previous sax strict mode accepted raw '<' in quoted attributes,
  // duplicate attributes and forbidden ']]>' character data. Saxes enforces
  // well-formed XML before the existing resource/element/attribute allowlists.
  const parser=new SaxesParser({xmlns:true});
  parser.on('error',fail);
  parser.on('doctype',fail);
  parser.on('processinginstruction',fail);
  parser.on('xmldecl',fail);
  parser.on('opentag',node=>{
    if (++nodes>30000 || stack.length>96 || node.uri!==SVG_NS || !SVG_ELEMENTS.has(node.local)) fail();
    if (!root) { if(node.local!=='svg'||stack.length)fail();root=true; }
    else if (!stack.length || stack.at(-1).name==='style') fail();
    const frame={name:node.local,css:''};
    stack.push(frame);
    for (const attr of Object.values(node.attributes)) {
      const n=String(attr.local||attr.name).toLowerCase(), value=String(attr.value);
      if (CONTROL.test(value) || n.startsWith('on')) fail();
      if (attr.uri===XMLNS_NS) {
        if (!(attr.name==='xmlns'&&value===SVG_NS) && !(attr.name==='xmlns:xlink'&&value===XLINK_NS)) fail();
        continue;
      }
      if (attr.uri===XML_NS) {
        if (n!=='space'&&n!=='lang') fail(); // Never allow xml:base.
        continue;
      }
      if (n==='href') { if ((attr.uri&&attr.uri!==XLINK_NS)||!LOCAL_REF.test(value))fail();continue; }
      if (attr.uri || (!SVG_ATTRS.has(n) && !/^aria-[a-z-]+$/.test(n) && !/^data-[a-z0-9-]+$/.test(n))) fail();
      if (n==='style'||URL_ATTRS.has(n)) { if(!validCss(value))fail(); }
    }
  });
  const text=value=>{ if(stack.at(-1)?.name==='style')stack.at(-1).css+=value; else if(!stack.length&&value.trim())fail(); };
  parser.on('text',text);
  parser.on('cdata',text);
  parser.on('closetag',()=>{
    const frame=stack.pop();
    if (!frame || (frame.name==='style'&&!validCss(frame.css))) fail();
  });
  try {parser.write(content).close();return root&&!failed&&stack.length===0;}
  catch{return false;}
}

function parseAsset(request) {
  if (!request || typeof request.name!=='string'||typeof request.content!=='string'||!['diagram','code'].includes(request.kind)) return null;
  const {kind,name,content}=request;
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,78}\.[A-Za-z0-9]{1,12}$/.test(name)||name.includes('..')||RESERVED_NAME.test(name)||!content.trim()||CONTROL.test(content)||Buffer.byteLength(content,'utf8')>MAX_ASSET_BYTES) return null;
  const ext=path.extname(name).slice(1).toLowerCase();
  if(kind==='diagram' ? ext!=='svg'||!validateSvg(content) : !CODE_EXTENSIONS.has(ext))return null;
  // Never export unsanitized SVG source under a misleading markup extension.
  // A genuine standalone SVG image must use the validated diagram route;
  // source (including broken XML) is available only as inert .txt.
  if(kind==='code'&&['xml','html'].includes(ext)&&isStandaloneSvgSource(content))return null;
  return {kind,name,content,ext};
}
function safeSelectedPath(selected,asset) {
  if (typeof selected!=='string'||!path.isAbsolute(selected)||CONTROL.test(selected)
    || /^\\\\[.?]\\/.test(selected) || selected.split(/[\\/]/).includes('..'))return false;
  const base=path.basename(selected);
  return path.extname(selected).slice(1).toLowerCase()===asset.ext
    && !/[<>:"|?*\u0000-\u001f]/.test(base) && !/[. ]$/.test(base) && !RESERVED_NAME.test(base);
}
function createChatAssetDownload({ getWindow, getGeneration, getDownloadsPath, showSaveDialog, writeFile }) {
  let busy=false;
  const trusted=(event,focus=false)=>{
    const win=getWindow();
    return !!win&&!win.isDestroyed()&&win.isVisible()&&(!focus||win.isFocused())
      && event?.sender===win.webContents&&event?.senderFrame===win.webContents.mainFrame;
  };
  return async function downloadChatAsset(event,request) {
    if (!trusted(event,true))return {ok:false,error:'Not allowed.'};
    if (busy)return {ok:false,error:'Another file is being saved.'};
    const asset=parseAsset(request);
    if (!asset)return {ok:false,error:'This file is not a supported, safe download.'};
    busy=true;
    const owner=getGeneration();
    try {
      const result=await showSaveDialog(getWindow(),{
        title:asset.kind==='diagram'?'Save diagram':'Save source code',
        defaultPath:path.join(getDownloadsPath(),asset.name),
        filters:[{name:asset.kind==='diagram'?'SVG image':'Source code',extensions:[asset.ext]}],
        properties:['showOverwriteConfirmation','createDirectory','dontAddToRecent'],
      });
      if(result?.canceled||!result?.filePath)return {ok:false,cancelled:true};
      if (!trusted(event)||getGeneration()!==owner)return {ok:false,cancelled:true};
      if (!safeSelectedPath(result.filePath,asset))return {ok:false,error:'Choose a file with the .'+asset.ext+' extension.'};
      await writeFile(result.filePath,asset.content,'utf8');
      return {ok:true};
    } catch {return {ok:false,error:'Could not save this file.'};}
    finally {busy=false;}
  };
}
module.exports={MAX_ASSET_BYTES,CODE_EXTENSIONS,validateSvg,validCss,parseAsset,safeSelectedPath,createChatAssetDownload};
