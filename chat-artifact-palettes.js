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
const THEME_GUIDANCE='Choose one named theme by the actual subject, audience, purpose, tone, and requested brand colors. Respect the user palette first; map custom colors to the closest available preset unless the runtime applies an explicit validated PPTX palette. Compare navy (blue), forest (green), teal (blue-green), charcoal (neutral), berry (rose), amber (ochre), plum (violet), terracotta (clay). Do not habitually choose navy or blue/white, alternate randomly, or use decoration unrelated to the subject. Keep one coherent palette throughout and preserve legibility.';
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
function explicitPptxPalette(prompt){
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
function applyArtifactTheme(plan,format,prompt,locked=null,forcedPalette=undefined){
 if(!themedFormat(format))return plan;
 const theme=(isTheme(locked)?locked:null)||explicitArtifactTheme(prompt)||(isTheme(plan.theme)?plan.theme:DEFAULT_THEME);
 const palette=format==='pptx'?(forcedPalette===undefined?explicitPptxPalette(prompt):forcedPalette):null;
 const {customPalette:unused,...rest}=plan;
 return {...rest,theme,...(palette&&{customPalette:validateCustomPalette(palette)})};
}
const LEGACY_PDF=Object.freeze({ink:'#243447',heading:'#163553',muted:'#52667A',rule:'#DCE5EE',code:'#EFF4F8',codeInk:'#1C3850',stripe:'#F4F7FA',white:'#FFFFFF'});
const pdfPalette=name=>{
 if(!isTheme(name)||name==='navy')return LEGACY_PDF;
 const t=THEMES[name],hex=color=>'#'+color;
 return {ink:hex(t.ink),heading:hex(t.dark),muted:hex(t.dark),rule:hex(t.soft),code:hex(t.soft),codeInk:hex(t.ink),stripe:hex(t.paper),white:'#FFFFFF'};
};
module.exports={THEMES,THEME_NAMES,DEFAULT_THEME,isTheme,themedFormat,THEME_GUIDANCE,explicitArtifactTheme,applyArtifactTheme,pdfPalette,explicitPptxPalette,validateCustomPalette,contrast};
