'use strict';

// Bounded semantic palettes. Existing deck colors remain unchanged so older
// downloaded decks and restored previews match.
const THEMES=Object.freeze(Object.fromEntries(Object.entries({
 navy:{dark:'17365D',accent:'4776BA',soft:'E5EFFB',paper:'F4F7FB',ink:'213147'},
 forest:{dark:'214F3D',accent:'418A64',soft:'E4F2E8',paper:'F4F8F5',ink:'223B30'},
 teal:{dark:'085B65',accent:'178B91',soft:'DDF4F2',paper:'F3F8F8',ink:'153A42'},
 charcoal:{dark:'293440',accent:'678395',soft:'E7EDF2',paper:'F5F7FA',ink:'24313F'},
 berry:{dark:'62334F',accent:'B35D89',soft:'F5E7F0',paper:'FBF6F8',ink:'46283C'},
 amber:{dark:'674112',accent:'90590C',soft:'FAEBCB',paper:'FCF8EE',ink:'382A18'},
 plum:{dark:'492E69',accent:'704599',soft:'EFE7F9',paper:'F8F5FC',ink:'342544'},
 terracotta:{dark:'753B2B',accent:'A54A2D',soft:'F7E4D9',paper:'FCF6F2',ink:'482B23'}
}).map(([name,palette])=>[name,Object.freeze(palette)])));
const THEME_NAMES=Object.freeze(Object.keys(THEMES));
const DEFAULT_THEME='charcoal';
const isTheme=name=>typeof name==='string'&&Object.hasOwn(THEMES,name);
const themedFormat=format=>['pdf','pptx','docx','xlsx'].includes(format);
const THEME_GUIDANCE='Choose one named theme by the actual subject, audience, purpose, tone, and requested brand colors. Respect the user palette first; map descriptive colors to the closest available preset unless the runtime applies an explicit validated native palette. Compare navy (blue), forest (green), teal (blue-green), charcoal (neutral), berry (rose), amber (ochre), plum (violet), terracotta (clay). Do not habitually choose navy or blue/white, alternate randomly, or use decoration unrelated to the subject. Keep one coherent palette throughout and preserve legibility.';
const names=THEME_NAMES.join('|');
function explicitArtifactTheme(prompt){
 const text=String(prompt||'').replace(/\b(?:titled|named|called|entitled)\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\u201c[^\u201d\r\n]*\u201d)/gi,' ');
 // Only affirmative, directly named theme instructions. Topic words and
 // negated preferences must not force a theme. The model handles custom
 // color phrases and multiple alternatives.
 const pattern=new RegExp('\\b(?:use|choose|apply|select|prefer|with|in)\\s+(?:(?:a|an|the)\\s+)?(?:"|\\x27)?('+names+')(?:"|\\x27)?\\s+(?:theme|palette)\\b|\\b(?:theme|palette)\\s*[:=]\\s*('+names+')\\b','gi');
 const choices=new Set();
 for(const m of text.matchAll(pattern)){
  if(/(?:do not|don['\u2019]t|never|avoid|not)\s*$/i.test(text.slice(Math.max(0,m.index-28),m.index)))continue;
  choices.add((m[1]||m[2]).toLowerCase());
 }
 return choices.size===1?[...choices][0]:null;
}
// Only user-authored, explicitly labelled six-digit HEX values become custom
// colors. No model-provided CSS, expressions, opacity or external values.
const CUSTOM_ROLES=Object.freeze(['background','surface','accent','secondaryAccent','text','muted','error']);
const ROLE_NAMES=Object.freeze({
 background:['primary background','background','main background'],surface:['secondary background','surface','panel background'],
 accent:['primary accent','accent'],secondaryAccent:['secondary accent','secondary accent color'],
 text:['primary text','text','foreground'],muted:['secondary text','muted text','muted','secondary foreground'],error:['error indicators','error indicator','error color','error']
});
const luminance=color=>{
 const c=[0,2,4].map(i=>parseInt(color.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
 return .2126*c[0]+.7152*c[1]+.0722*c[2];
};
const contrast=(a,b)=>(Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
function paletteError(message){return Object.assign(Error(message),{code:'FLOW_ARTIFACT_PALETTE_INVALID'});}
function validateCustomPalette(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==CUSTOM_ROLES.length||!CUSTOM_ROLES.every(role=>Object.hasOwn(value,role)&&typeof value[role]==='string'&&/^[0-9A-F]{6}$/.test(value[role])))throw paletteError('The custom palette must use explicit six-digit HEX colors.');
 // Every foreground must remain readable on both the background and panels.
 for(const role of ['text','muted','accent','secondaryAccent','error'])for(const bg of ['background','surface'])if(contrast(value[role],value[bg])<4.5)throw paletteError('The custom palette does not meet readable text contrast for '+role+' on '+bg+'.');
 return Object.fromEntries(CUSTOM_ROLES.map(role=>[role,value[role]]));
}
function explicitArtifactPalette(prompt){
 const rows=String(prompt||'').replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g,'').split(/\r?\n/),colors={};
 for(let row of rows){
  row=row.trim();if(row.startsWith('>'))continue;
  row=row.replace(/^[\-+*]\s+|^\d+[.)]\s+/,'');
  let label,body;
  if(row.startsWith('|')){const cells=row.split('|').slice(1).map(c=>c.trim());label=cells.shift();body=cells.join(' ');}
  else{const m=/^([^:]{1,50}):\s*(.+)$/.exec(row);if(!m)continue;[,label,body]=m;}
  label=label.replace(/\*\*/g,'').trim().toLowerCase();
  const role=CUSTOM_ROLES.find(r=>ROLE_NAMES[r].includes(label));if(!role)continue;
  const matches=[...String(body).matchAll(/#([0-9a-f]{6})(?![0-9a-z])/gi)].map(m=>m[1].toUpperCase());
  if(!matches.length){if(String(body).includes('#'))throw paletteError('Invalid six-digit HEX color for '+label+'.');continue;}
  if(new Set(matches).size!==1||colors[role]&&colors[role]!==matches[0])throw paletteError('Conflicting HEX colors for '+label+'.');
  colors[role]=matches[0];
 }
 if(!Object.keys(colors).length)return null;
 if(!colors.background||!colors.accent||!colors.text)throw paletteError('Specify at least primary background, primary accent and primary text as six-digit HEX colors.');
 return validateCustomPalette({background:colors.background,surface:colors.surface||colors.background,accent:colors.accent,secondaryAccent:colors.secondaryAccent||colors.accent,text:colors.text,muted:colors.muted||colors.text,error:colors.error||colors.accent});
}
// Compatibility name for existing callers; all native formats use the same trusted input contract.
const explicitPptxPalette=explicitArtifactPalette;
function validatePresentationStyle(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==3||!['minimal','showNumbers','firstSlide'].every(k=>Object.hasOwn(value,k))||typeof value.minimal!=='boolean'||typeof value.showNumbers!=='boolean'||!['auto','cover','content'].includes(value.firstSlide))throw paletteError('Invalid bounded presentation style.');
 return {minimal:value.minimal,showNumbers:value.showNumbers,firstSlide:value.firstSlide};
}
function explicitPresentationStyle(prompt){
 const text=String(prompt||'').replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)/g,' ').replace(/^\s*>.*$/gm,' ').replace(/"[^"\r\n]*"|\u201c[^\u201d\r\n]*\u201d/g,' ');
 const minimal=/\b(?:minimal(?:ist)?|clean|simple)\s+(?:slide|presentation|deck|visual|layout|design|theme|style)\b|\b(?:no|without)\s+(?:decorative\s+)?(?:frames?|borders?|branding|watermarks?)\b/i.test(text);
 const noNumbers=/\b(?:no|without|omit|remove)\s+(?:the\s+)?(?:slide\s+(?:numbers?|numbering)|number badges)\b/i.test(text);
 const content=/\b(?:no|without|skip|omit)\s+(?:a\s+|the\s+)?(?:title|cover)\s+slide\b|\b(?:first|opening)\s+slide\s+(?:should|must|shall|to)\s+(?:be\s+)?(?:content|substantive)\b|\bstart\s+with\s+(?:the\s+)?(?:content|topic)\b/i.test(text);
 const cover=/\b(?:include|add|start with|use)\s+(?:a\s+|the\s+)?(?:title|cover)\s+slide\b|\b(?:first|opening)\s+slide\s+(?:should|must|shall|to)\s+(?:be\s+)?(?:a\s+)?(?:cover|title)\b/i.test(text);
 if(!minimal&&!noNumbers&&!content&&!cover)return null;
 return validatePresentationStyle({minimal,showNumbers:!noNumbers,firstSlide:content&&!cover?'content':cover&&!content?'cover':'auto'});
}
function nativeDocumentPalette(theme,customPalette){
 const p=isTheme(theme)?THEMES[theme]:THEMES[DEFAULT_THEME];
 if(!customPalette)return {...p,onDark:'FFFFFF',secondaryAccent:p.dark,muted:p.dark,chartColors:[p.accent,p.dark,p.ink]};
 const c=validateCustomPalette(customPalette);
 return {dark:c.accent,accent:c.accent,soft:c.surface,paper:c.background,ink:c.text,onDark:c.background,secondaryAccent:c.secondaryAccent,muted:c.muted,chartColors:[c.accent,c.secondaryAccent,c.muted]};
}
const PAPER_COLORS=Object.freeze({white:'#FFFFFF',cream:'#FFF8E7',ivory:'#FFFFF0',parchment:'#F7F1E1',sand:'#F8F3EA',sage:'#F2F6F3',slate:'#F1F5F9'});
const isPaper=name=>typeof name==='string'&&Object.hasOwn(PAPER_COLORS,name);
const paperHex=name=>isPaper(name)?PAPER_COLORS[name]:PAPER_COLORS.white;
const PAPER_ALIASES=Object.freeze([
 ['cream',/\bcream(?:[ -]colou?red)?\b/i],
 ['ivory',/\bivory\b/i],
 ['parchment',/\bparchment\b/i],
 ['sand',/\bsand(?:stone)?\b/i],
 ['sage',/\bsage\b/i],
 ['slate',/\b(?:soft\s+slate|light\s+slate|slate\s+(?:paper|background))\b/i],
 ['white',/\bwhite\b/i],
]);
const THEME_ALIASES=Object.freeze([
 ['forest',/\b(?:forest(?:[ -]green)?|emerald|moss)\b/i],
 ['navy',/\b(?:navy(?:[ -]blue)?|deep[ -]blue)\b/i],
 ['teal',/\bteal\b/i],
 ['charcoal',/\b(?:charcoal|graphite)\b/i],
 ['berry',/\b(?:berry|burgundy|rose)\b/i],
 ['amber',/\b(?:amber|ochre|gold)\b/i],
 ['plum',/\b(?:plum|violet|purple)\b/i],
 ['terracotta',/\b(?:terracotta|clay|rust)\b/i],
]);
function pdfStyle(prompt){
 const text=String(prompt||'').replace(/\b(?:titled|named|called|entitled)\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\u201c[^\u201d\r\n]*\u201d)/gi,' ').replace(/["\u201c][^"\u201d\r\n]*["\u201d]/g,' ');
 const styleCue=/\b(?:use|using|with|in|apply|prefer|background|paper|theme|palette|colou?rs?|design)\b/i;
 const negated=(index,wordRe)=>{
  const before=text.slice(Math.max(0,index-48),index);
  return /\b(?:not|avoid|never|without|don['\u2019]t|do\s+not)\b[^.;\n]{0,40}$/i.test(before)||
   new RegExp('\\b(?:not|avoid|never|without|don[\'\u2019]t|do\\s+not)\\b[^.;\\n]{0,50}'+wordRe.source,'i').test(text.slice(Math.max(0,index-50),index+40));
 };
 // First match affirmative explicit paper + theme pairs (e.g. "cream/forest-green",
 // "ivory and plum", "parchment with terracotta").
 const pairSep=/\s*(?:\/|&|and|with|,)\s*/i;
 let paper=null,theme=null;
 for(const [pName,pRe] of PAPER_ALIASES){
  for(const [tName,tRe] of THEME_ALIASES){
   const fwd=new RegExp('('+pRe.source+')'+pairSep.source+'('+tRe.source+')','ig');
   const rev=new RegExp('('+tRe.source+')'+pairSep.source+'('+pRe.source+')','ig');
   for(const m of [...text.matchAll(fwd),...text.matchAll(rev)]){
    const win=text.slice(Math.max(0,m.index-28),m.index+m[0].length+28);
    if(!styleCue.test(win))continue;
    if(/\b(?:not|avoid|never|without|don['\u2019]t|do\s+not)\b[^.;\n]{0,40}$/i.test(text.slice(Math.max(0,m.index-44),m.index)))continue;
    if(negated(m.index,pRe)||negated(m.index,tRe))continue;
    paper=pName;theme=tName;break;
   }
   if(paper)break;
  }
  if(paper)break;
 }
 if(!paper){
  for(const [pName,pRe] of PAPER_ALIASES){
   const re=new RegExp('('+pRe.source+')\\s+(?:paper|background)\\b','ig');
   for(const m of text.matchAll(re)){
    if(negated(m.index,pRe))continue;
    paper=pName;break;
   }
   if(paper)break;
  }
 }
 return {...(paper&&{paper}),...(theme&&{theme})};
}
function applyArtifactTheme(plan,format,prompt,locked=null,forcedPalette=undefined,forcedPaper=null,forcedPresentationStyle=undefined){
 if(!themedFormat(format))return plan;
 const style=format==='pdf'?pdfStyle(prompt):{};
 const theme=(isTheme(locked)?locked:null)||explicitArtifactTheme(prompt)||style.theme||(isTheme(plan.theme)?plan.theme:DEFAULT_THEME);
 const paper=format==='pdf'?((isPaper(forcedPaper)?forcedPaper:null)||style.paper||(isPaper(plan.paper)?plan.paper:null)):null;
 const palette=forcedPalette===undefined?explicitArtifactPalette(prompt):forcedPalette;
 const presentationStyle=format==='pptx'?(forcedPresentationStyle===undefined?explicitPresentationStyle(prompt):forcedPresentationStyle&&validatePresentationStyle(forcedPresentationStyle)):null;
 const {customPalette:unused,paper:unusedPaper,presentationStyle:unusedStyle,...rest}=plan;
 return {...rest,theme,...(paper&&paper!=='white'&&{paper}),...(palette&&{customPalette:validateCustomPalette(palette)}),...(presentationStyle&&{presentationStyle})};
}
const LEGACY_PDF=Object.freeze({ink:'#243447',heading:'#163553',muted:'#52667A',rule:'#DCE5EE',code:'#EFF4F8',codeInk:'#1C3850',stripe:'#F4F7FA',white:'#FFFFFF',paper:'#FFFFFF',surface:'#FFFFFF',onDark:'#FFFFFF'});
const pdfPalette=(name,paper=null,customPalette=null)=>{
 if(customPalette){const p=nativeDocumentPalette(name,customPalette),hex=v=>'#'+v;return {ink:hex(p.ink),heading:hex(p.accent),muted:hex(p.muted),rule:hex(p.secondaryAccent),code:hex(p.soft),codeInk:hex(p.ink),stripe:hex(p.soft),white:hex(p.paper),paper:hex(p.paper),surface:hex(p.soft),onDark:hex(p.onDark)};}
 const bg=isPaper(paper)&&paper!=='white'?PAPER_COLORS[paper]:null;
 if(!isTheme(name)||name==='navy'){
  return bg?{...LEGACY_PDF,paper:bg,surface:bg}:LEGACY_PDF;
 }
 const t=THEMES[name],hex=color=>'#'+color;
 return {ink:hex(t.ink),heading:hex(t.dark),muted:hex(t.dark),rule:hex(t.soft),code:hex(t.soft),codeInk:hex(t.ink),stripe:hex(t.paper),white:'#FFFFFF',paper:bg||'#FFFFFF',surface:bg||'#FFFFFF',onDark:'#FFFFFF'};
};
module.exports={PAPER_COLORS,isPaper,paperHex,pdfStyle,THEMES,THEME_NAMES,DEFAULT_THEME,isTheme,themedFormat,THEME_GUIDANCE,explicitArtifactTheme,applyArtifactTheme,pdfPalette,explicitPptxPalette,explicitArtifactPalette,nativeDocumentPalette,validateCustomPalette,explicitPresentationStyle,validatePresentationStyle,contrast};
