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
const THEME_GUIDANCE='Choose one named theme by the actual subject, audience, purpose, tone, and requested brand colors. Respect the user palette first; map custom colors to the closest available preset. Compare navy (blue), forest (green), teal (blue-green), charcoal (neutral), berry (rose), amber (ochre), plum (violet), terracotta (clay). Do not habitually choose navy or blue/white, alternate randomly, or use decoration unrelated to the subject. Keep one coherent palette throughout and preserve legibility.';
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
function applyArtifactTheme(plan,format,prompt,locked=null){
 if(!themedFormat(format))return plan;
 const theme=(isTheme(locked)?locked:null)||explicitArtifactTheme(prompt)||(isTheme(plan.theme)?plan.theme:DEFAULT_THEME);
 return {...plan,theme};
}
const LEGACY_PDF=Object.freeze({ink:'#243447',heading:'#163553',muted:'#52667A',rule:'#DCE5EE',code:'#EFF4F8',codeInk:'#1C3850',stripe:'#F4F7FA',white:'#FFFFFF'});
const pdfPalette=name=>{
 if(!isTheme(name)||name==='navy')return LEGACY_PDF;
 const t=THEMES[name],hex=color=>'#'+color;
 return {ink:hex(t.ink),heading:hex(t.dark),muted:hex(t.dark),rule:hex(t.soft),code:hex(t.soft),codeInk:hex(t.ink),stripe:hex(t.paper),white:'#FFFFFF'};
};
module.exports={THEMES,THEME_NAMES,DEFAULT_THEME,isTheme,themedFormat,THEME_GUIDANCE,explicitArtifactTheme,applyArtifactTheme,pdfPalette};
