// Semantic diagram colors are derived from the same palette tokens as the chat.
// Only resolved hex colors reach Mermaid's generated CSS; no source-provided styles.
export function rgbToHex(value) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(value);
  if (!match) return null;
  if (match.slice(1).some(v => Number(v) > 255)) return null;
  return '#' + match.slice(1).map(n => Number(n).toString(16).padStart(2,'0')).join('');
}
const channels = hex => [1,3,5].map(i => parseInt(hex.slice(i,i+2),16));
const hex = values => '#' + values.map(value => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2,'0')).join('');
export function mix(a,b,amount) {
  return hex(channels(a).map((component,i) => component * (1-amount) + channels(b)[i] * amount));
}
function luminance(color) {
  const [r,g,b] = channels(color).map(c => {const s=c/255;return s<=.04045?s/12.92:((s+.055)/1.055)**2.4;});
  return .2126*r + .7152*g + .0722*b;
}
export function contrast(a,b) {
  const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
}
function legible(color, surface, threshold) {
  if (contrast(color,surface)>=threshold) return color;
  const target = contrast('#000000',surface)>contrast('#ffffff',surface) ? '#000000' : '#ffffff';
  for (let level=.05;level<=1.001;level+=.05) {
    const candidate=mix(color,target,Math.min(level,1));
    if (contrast(candidate,surface)>=threshold) return candidate;
  }
  return target;
}
export function makeDiagramPalette(raw) {
  const surface = rgbToHex(raw.surface) || '#ffffff';
  const dark = luminance(surface)<.23;
  const ink=legible(rgbToHex(raw.ink)|| (dark?'#ffffff':'#192334'),surface,4.5);
  const muted=legible(rgbToHex(raw.muted)||ink,surface,4.5);
  const brand=rgbToHex(raw.brand)||'#647ac4';
  const highContrast=raw.highContrast===true;
  const colors={ brand, teal:dark?'#52d6c4':'#087f87', amber:dark?'#ffca72':'#a96213', violet:dark?'#baa7ff':'#7150bd', red:dark?'#ff949f':'#b93659' };
  const tint = (accent, strength=highContrast?.22:.16) => {
    for (let alpha=strength;alpha>=0;alpha-=.02) {
      const fill=mix(surface,accent,Math.max(alpha,0));
      if (contrast(ink,fill)>=4.5) return fill;
    }
    return surface;
  };
  const border = (accent, fill) => legible(accent,fill,3);
  const primary=tint(brand), decision=tint(colors.amber,.2), terminal=tint(colors.teal,.19), storage=tint(colors.violet,.17);
  const edge=legible(muted,surface,4.5);
  const neutral=tint(brand,highContrast?.12:.065);
  const pieText=dark?'#10131a':'#ffffff';
  const pieHue=[brand,colors.teal,colors.amber,colors.violet,colors.red,'#3174b8','#947950','#35935d','#d25f9a','#567b8d','#8c5bc4','#c9653b'];
  const pieColors=pieHue.map(c=>legible(c,pieText,4.5));
  return { surface,dark,highContrast,ink,muted,primary,decision,terminal,storage,neutral,edge,
    primaryBorder:border(brand,primary),decisionBorder:border(colors.amber,decision),
    terminalBorder:border(colors.teal,terminal),storageBorder:border(colors.violet,storage),
    neutralBorder:border(legible(muted,surface,3),neutral),pieText,pieColors,
  };
}
// Source directives/front matter, action links, HTML and custom styles are not rendered.
// Invalid or unsupported code is shown as plain text instead of silently changing its meaning.
export function isSafeDiagramSource(code) {
  if(typeof code!=='string'||!code.trim()||code.length>20000) return false;
  if(/^\s*---\s*$/m.test(code)||/%%\s*\{/.test(code)) return false;
  if(/(?:^|[\n;])\s*(?:click|style|classDef|linkStyle)\b/i.test(code)) return false;
  if(/<\s*\/?\s*(?:script|style|a|img|svg|iframe|foreignObject|object|embed|video|audio|link|meta)\b/i.test(code)) return false;
  if(/@\s*\{[^}]*\b(?:img|icon|href|url|style|css)\s*:/is.test(code)) return false;
  return true;
}
// Only standalone flowchart presentation directives whose entire syntax is
// recognized can be discarded. Never send source CSS to Mermaid. Deny unknown
// values, functions, URLs, directives, mixed statements, and multiline labels.
function removableFlowStyle(line) {
  const match = line.match(/^\s*(classDef|style|linkStyle)\s+([A-Za-z0-9_-]+(?:,[A-Za-z0-9_-]+)*)\s+(.+?)\s*;?\s*$/);
  if (!match) return false;
  const [,,targets,body] = match;
  if (match[1] === 'linkStyle' ? !/^(?:default|\d+(?:,\d+)*)$/.test(targets) : !/^[A-Za-z_][\w-]*(?:,[A-Za-z_][\w-]*)*$/.test(targets)) return false;
  const declarations = body.split(',');
  if (!declarations.length || declarations.length > 16) return false;
  const colors = /^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|black|white|gray|grey|red|green|blue|yellow|orange|purple|pink|brown|cyan|magenta|navy|teal|silver|lime|gold|none|transparent)$/i;
  return declarations.every(raw => {
    const pair = raw.trim().match(/^([a-z-]+)\s*:\s*([^;]+)$/i);
    if (!pair) return false;
    const [,key,value] = pair;
    if (['fill','stroke','color'].includes(key)) return colors.test(value);
    if (['stroke-width','font-size','rx','ry'].includes(key)) return /^\d{1,3}(?:\.\d{1,2})?(?:px|pt)?$/.test(value);
    if (['opacity','fill-opacity','stroke-opacity'].includes(key)) return /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(value);
    if (key==='font-weight') return /^(?:normal|bold|[1-9]00)$/.test(value);
    if (key==='stroke-dasharray') return /^(?:none|\d{1,3}(?:[ ]+\d{1,3}){0,5})$/.test(value);
    return false;
  });
}
export function prepareDiagramSource(code) {
  if (typeof code !== 'string' || code.length > 20000) return null;
  if (isSafeDiagramSource(code)) return code;
  // Other Mermaid diagram grammars use class/style-like words structurally.
  // Restrict recovery to explicitly recognized flowchart declarations only.
  if (!/^\s*(?:flowchart|graph)\s+(?:TB|TD|BT|LR|RL)\b/i.test(code)) return null;
  let quoted=false, depth=0, removed=0;
  const normalized=code.split(/\r?\n/).map(line=>{
    if(!quoted&&depth===0&&removableFlowStyle(line)){removed++;return '';}
    for(let i=0;i<line.length;i++){
      if(line[i]==='\\'){i++;continue;}
      if(line[i]==='"'){quoted=!quoted;continue;}
      if(quoted)continue;
      if('([{'.includes(line[i]))depth++;
      else if(')]}'.includes(line[i]))depth=Math.max(0,depth-1);
    }
    return line;
  }).join('\n');
  return removed>0&&isSafeDiagramSource(normalized)?normalized:null;
}
export function makeThemeVariables(p) {
  const result = {
    darkMode:p.dark, background:p.surface,
    primaryColor:p.primary, primaryTextColor:p.ink, primaryBorderColor:p.primaryBorder,
    secondaryColor:p.decision, secondaryTextColor:p.ink, secondaryBorderColor:p.decisionBorder,
    tertiaryColor:p.terminal, tertiaryTextColor:p.ink, tertiaryBorderColor:p.terminalBorder,
    textColor:p.ink, lineColor:p.edge, arrowheadColor:p.edge,
    mainBkg:p.primary, nodeBkg:p.primary, nodeBorder:p.primaryBorder, nodeTextColor:p.ink,
    clusterBkg:p.neutral, clusterBorder:p.neutralBorder, titleColor:p.ink,
    defaultLinkColor:p.edge, edgeLabelBackground:p.surface, flowContainerStroke:p.neutralBorder,
    radius:7, strokeWidth:p.highContrast?2:1.4, fontFamily:'Segoe UI, Arial, sans-serif',
    fontSize:'15px', fontWeight:500, useGradient:false, dropShadow:'none',
    actorBkg:p.primary, actorBorder:p.primaryBorder, actorTextColor:p.ink, actorLineColor:p.edge,
    signalColor:p.edge, signalTextColor:p.ink, labelBoxBkgColor:p.neutral, labelBoxBorderColor:p.neutralBorder,
    labelTextColor:p.ink, loopTextColor:p.ink, noteBkgColor:p.decision,
    noteBorderColor:p.decisionBorder, noteTextColor:p.ink, noteFontWeight:500,
    activationBkgColor:p.storage, activationBorderColor:p.storageBorder, sequenceNumberColor:p.surface,
    rectBkgColor:p.neutral, classText:p.ink, rowOdd:p.neutral, rowEven:p.surface,
    stateBkg:p.primary, stateLabelColor:p.ink, transitionColor:p.edge, transitionLabelColor:p.ink,
    compositeBackground:p.neutral, compositeTitleBackground:p.primary, compositeBorder:p.neutralBorder,
    altBackground:p.neutral, labelBackgroundColor:p.surface, innerEndBackground:p.edge,
    sectionBkgColor:p.neutral, altSectionBkgColor:p.surface, sectionBkgColor2:p.neutral,
    taskBkgColor:p.primary, taskBorderColor:p.primaryBorder, taskTextColor:p.ink,
    taskTextOutsideColor:p.ink, taskTextLightColor:p.ink, taskTextDarkColor:p.ink,
    activeTaskBkgColor:p.storage, activeTaskBorderColor:p.storageBorder,
    doneTaskBkgColor:p.terminal, doneTaskBorderColor:p.terminalBorder,
    critBkgColor:p.decision, critBorderColor:p.decisionBorder, gridColor:p.neutralBorder, todayLineColor:p.primaryBorder,
    pieTitleTextColor:p.ink, pieSectionTextColor:p.pieText, pieLegendTextColor:p.ink,
    pieStrokeColor:p.surface, pieStrokeWidth:'1.5px', pieOuterStrokeColor:p.neutralBorder, pieOuterStrokeWidth:'1.5px', pieOpacity:'1',
  };
  p.pieColors.forEach((color,index)=>{result['pie'+(index+1)]=color;});
  return result;
}
