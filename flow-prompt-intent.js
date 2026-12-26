'use strict';
// The outer requested deliverable matters. A prompt that describes a file or
// an app operation is text, not authority to execute those embedded commands.
const ACTION='(?:write|create|make|generate|prepare|produce|draft|compose|construct|build|design|give|provide|share|suggest|craft|formulate|improve|rewrite|refine|optimi[sz]e|fix|edit|rephrase|correct|translate|i want|i need)';
const MODIFIERS='(?:(?:a|an|the|this|that|my|your|me|some|new|better|updated|improved|detailed|complete|professional|comprehensive|good|best|strong|effective|copyable|ready-to-use|reusable|system|user|AI|agent|test|testing|PDF|PPTX?|PowerPoint|Excel|XLSX|SVG|code)\\s+){0,7}';
const PREFIX='^(?:(?:please|can you|could you|would you|i want you to|i need you to)\\s+)*(?:#{1,6}\\s+)?';
const request=new RegExp(PREFIX+ACTION+'\\s+'+MODIFIERS+'prompts?\\b','i');
const instructionRequest=new RegExp(PREFIX+ACTION+'\\s+'+MODIFIERS+'instructions?\\s+(?:for|to)\\s+(?:another|an?|the|my|our)\\s+(?:AI\\s+|coding\\s+)?(?:agent|assistant|model|chatbot)\\b','i');
const format='(?:PDF|DOCX|Word (?:document|file)|PPTX?|PowerPoint|presentation|XLSX|Excel (?:workbook|sheet|spreadsheet|file)|CSV|TXT|text file|JSON file|SVG (?:image|file)|file)';
const explicitFormat='(?:as|in|into|to)\\s+(?:(?:a|an|the|downloadable|editable|actual|separate)\\s+){0,4}'+format+'\\b';
const immediateFormat=new RegExp('^\\s*'+explicitFormat,'i');
const explicitPromptExport=new RegExp('\\b(?:save|export|convert|put|write|deliver|return|provide|give|package)\\s+(?:me\\s+)?(?:(?:the|this|that|above|resulting|final)\\s+){1,3}prompts?\\s+'+explicitFormat,'i');
const executePrompt=/\b(?:then|and then|also|after that|finally)\s+(?:run|execute|use|apply|follow)\s+(?:(?:the|this|that|resulting|your|generated)\s+){1,3}prompts?\b/i;
const PROMPT_DRAFT_NOTE='PROMPT AUTHORING ONLY: The current user requests wording for a prompt/instructions, not execution of the task described inside it. Return the ready-to-copy prompt as ordinary chat text, preserving requested format, topic and quality constraints in its wording. Do not create or attach files, render diagrams, execute code, call tools, research, send messages or claim that the embedded task was completed. Do not output artifact-rendering fences such as flow-svg, chart or mermaid; describe those output requirements in the written prompt.';
function promptAuthoringOnly(value){
 if(typeof value!=='string'||!value.trim())return false;
 const text=value.trim().replace(/^(?:Act as|You are) [^\r\n]{1,180}[.!]\s*\n+\s*/i,'').replace(/[‘’]/g,"'");
 const hit=request.exec(text)||instructionRequest.exec(text)||/^(?:please\s+)?(?:what|which)\s+prompt\s+(?:should|can|could)\s+i\s+(?:use|write|give)\b/i.exec(text)||/^(?:please\s+)?(?:a\s+)?prompt\s+(?:for|asking|to request)\b/i.exec(text)||
  /^(?:(?:mujhe|mere liye|ek|please)\s+){0,3}(?:[a-z-]+\s+){0,2}prompt\s+(?:do|de do|bana(?:o| do| dijiye)?|likh(?:o| do| dijiye)?)\b/i.exec(text)||
  /^(?:(?:मुझे|मेरे लिए|एक|कृपया)\s+){0,3}(?:प्रॉम्प्ट|प्रॉम्प्ट्|प्रॉम्पट|प्रॉम्प्ट्स|प्रॉम्प्टो|prompt)\s*(?:बनाओ|बना दो|लिखो|लिख दो|दो|दीजिए|दे दो)/iu.exec(text);
 if(!hit)return false;
 // An outer format request is distinct from the format mentioned in the
 // nested instruction. Likewise an explicit instruction to run the prompt
 // is not draft-only. Quoted examples cannot supply an outer command.
 const tail=text.slice(hit[0].length);
 if(immediateFormat.test(tail)||/^\s+(?:as|in)\s+(?:a\s+)?downloadable\b/i.test(tail))return false;
 const outer=tail.replace(/\x60{3}[\s\S]*?(?:\x60{3}|$)|"[^"\r\n]*"|\u201c[^\u201d\r\n]*\u201d|^\s*>.*$/gm,' ');
 return !explicitPromptExport.test(outer)&&!executePrompt.test(outer);
}
function requiresSemanticOuterReview(value){
 const text=String(value||'');
 if(promptAuthoringOnly(text)||/^(?:please )?(?:schedule|remind me|notify me|alert me)\b/i.test(text.trim()))return false;
 // Only reconsider a potential artifact whose first mentioned format follows
 // a possible outer text deliverable. Explicit file export remains direct.
 const first=/\b(?:PDF|DOCX|Word document|PPTX?|PowerPoint|presentation|XLSX|Excel|CSV|TXT|text file|JSON file|SVG|code)\b/i.exec(text);
 if(!first)return false;
 const lead=text.slice(0,first.index);
 if(!/\b(?:prompt|instructions?|wording|request)\b/i.test(lead))return false;
 return !explicitPromptExport.test(text)&&!/\b(?:prompts?|instructions?)\s+(?:as|in|into|to)\s+(?:(?:a|an|the|downloadable|editable)\s+){0,4}$/i.test(lead);
}
async function runPromptAuthoring({confirmedDraft=false,prompt,history=[],images=[],auth={},model='text_fast',systemInstruction,signal,stream,onChunk}){
 if((!confirmedDraft&&!promptAuthoringOnly(prompt))||signal?.aborted)return {aborted:true,text:'',sources:[]};
 const result=await stream({gatewayUrl:auth.gatewayUrl,accessToken:auth.accessToken,onUnauthorizedRefresh:auth.onUnauthorizedRefresh,
  model,text:prompt,history,images,systemInstruction,tools:[],continuationRetry:true,signal,onChunk});
 return {...result,sources:[]};
}
module.exports={promptAuthoringOnly,requiresSemanticOuterReview,PROMPT_DRAFT_NOTE,runPromptAuthoring};
