'use strict';
// Harmless deterministic synthetic content only, no external model or provider.
const {streamFlowChat}=require('../../gateway-client'),{randomUUID}=require('node:crypto'),assert=require('node:assert/strict');
async function complete(params,raw){
  const id=randomUUID(),frame=(seq,event,body)=>'id: '+seq+'\nevent: '+event+'\ndata: '+JSON.stringify({event_id:seq,request_id:id,...body})+'\n\n';
  return streamFlowChat({...params,gatewayUrl:'https://fixture.invalid',accessToken:'fixture-only',fetchImpl:async(_url,request)=>{
    assert.equal(request.headers['Idempotency-Key'],params.idempotencyKey);const payload=JSON.parse(request.body);assert.equal(payload.model,'text_fast');assert.deepEqual(payload.tools,[]);assert.equal(payload.input.history,undefined);assert.equal(payload.input.toolProfile,undefined);assert.equal(payload.input.files,undefined);assert.equal(payload.input.images,undefined);
    return new Response([frame(1,'started',{}),frame(2,'delta',{text:raw}),frame(3,'completed',{state:'SUCCEEDED'})].join(''),{headers:{'content-type':'text/event-stream','x-request-id':id}});
  }});
}
function makeResponse(calls){
  function response(params){
    calls.push(JSON.parse(params.text.split("\n")[0]).assignedTopics);
    const task=JSON.parse(params.text.split('\n')[0]);
    const sections=task.assignedTopics.map((topic,j)=>({heading:topic,paragraphs:[
      `Study ${topic} as a measurable system. Identify the dimensions that change over time, distinguish the physical process from the reported indicator, and formulate a question that could be evaluated with observations. An explicit scope prevents a regional finding from being confused with a universal pattern.`,
      `For ${topic}, choose the observation interval before collecting data. A daily average highlights sustained conditions but can hide unusually short events. Retaining observations at their original intervals allows an analyst to compare both timescales and identify whether aggregation introduced an apparent trend.`,
      `When evaluating ${topic}, document the instrument, collection location and measurement units. Instruments can disagree because they measure at different heights or sample different areas. An independent check using a nearby source can distinguish instrumentation differences from changes in the actual environment.`,
      `A baseline for ${topic} describes expected conditions over a defined reference period. Select a period that covers seasonal variation and state any gaps. Comparing a new measurement to this baseline is useful only when the measurement methods and seasonal conditions are comparable.`,
      `The uncertainty around ${topic} has more than one source. Measurement uncertainty reflects the limitations of instruments, while sampling uncertainty reflects which observations were taken. Report these separately so that a decision maker understands whether more precise equipment or wider coverage would help.`,
      `Consider how the spatial scale of ${topic} affects interpretation. Measurements near a particular feature may differ from the values reported for an entire region. A map of coverage with a clear legend helps expose sampling gaps rather than implying that all locations behave identically.`,
      `Check the assumptions behind a forecast of ${topic}. A model may assume a stable relationship between variables that is useful in ordinary conditions but unreliable during extreme events. Comparing predicted outcomes with independent observations provides a practical way to assess the model.`,
      `When two measurements relevant to ${topic} vary together, investigate plausible mechanisms before declaring a cause. A shared seasonal effect can produce a correlation even if neither variable directly controls the other. Use additional evidence and explain which competing interpretations remain possible.`,
      `To compare scenarios for ${topic}, define inputs and outputs consistently. Change a clearly specified assumption while keeping the other scenario settings stable. Record the differing assumptions alongside the resulting estimates so that readers can reproduce the reasoning without relying on an unexplained ranking.`,
      `For a long historical series on ${topic}, inspect missing observations and changes in collection methods. A discontinuity can reflect a replaced instrument or an altered administrative boundary rather than an environmental change. Preserve metadata and flag segments where a comparison is not supported.`,
      `A practical interpretation of ${topic} should connect a result to an actual decision. Identify which actor uses the result, when a decision must be made, and the cost of responding too late. This makes it possible to discuss the consequences of uncertainty without overstating precision.`,
      `Visualize ${topic} using axes with explicit units and an appropriate scale. Show the underlying data range rather than presenting a single attractive average. If an interval is estimated, label it as an estimate and distinguish it from the direct observations in both the legend and caption.`,
      `Investigate outliers in ${topic} rather than automatically removing them. A value outside the usual range may identify a recording error, but it may also represent the event that matters most. Write a transparent inclusion rule and retain the original data so the choice can be checked.`,
      `In studying ${topic}, distinguish a short-term response from a long-term cumulative consequence. A moderate change repeated over a season may be more important than an intense but isolated event. Compare these patterns using a consistent reporting period and explain why the chosen summary metric fits.`,
      `For planning around ${topic}, an uncertainty range is often more informative than one precise number. Consider lower and upper plausible scenarios and identify which actions are useful in both. When decisions depend on a threshold, explain how a result near that threshold would be reviewed.`,
      `Review a claim about ${topic} by looking for its underlying evidence. Ask whether the observations support the geographic area, period and mechanism mentioned in the claim. Note where the evidence is indirect and avoid converting an illustrative example into a claim about an actual event.`,
      `Summarize ${topic} by separating what has been observed, what has been modeled, and what is assumed for the exercise. A useful review identifies an unresolved question and the next observation needed to answer it. This gives a learner a concrete way to extend the analysis responsibly.`
    ]}));
    if(task.originalRequest?.includes('comparison table')&&task.currentPart===task.totalParts){
      const section=sections.at(-1);section.blocks=section.paragraphs.map(text=>({kind:'prose',text}));delete section.paragraphs;
      section.blocks.push({kind:'table',headers:['Observation','Use'],rows:[['Daily average','Compare sustained conditions'],['Peak value','Identify a short event']]},{kind:'code',language:'Python',text:'values = [12, 18, 21]\nprint(sum(values) / len(values))'});
    }
    return complete(params,JSON.stringify({filename:'Weather.pdf',title:'Weather and climate',theme:'forest',sections}));
  }

return response;
}
module.exports={makeResponse};
