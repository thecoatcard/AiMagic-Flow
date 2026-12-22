'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fileType, validateSelection, readFiles, validatePayload, documentRequest, MAX_FILE_BYTES } = require('../chat-attachments');
const { streamFlowChat } = require('../gateway-client');
const encode = (data) => Buffer.from(data).toString('base64');
const txt = { mimeType: 'text/plain', data: encode('Fixture data') };
const pdf = { mimeType: 'application/pdf', data: encode('%PDF-1.7\nfixture') };
const png = { mimeType: 'image/png', data: encode([137,80,78,71,13,10,26,10,1,2]) };
test('accept only supported names and bound count, individual and aggregate sizes', () => {
  assert.equal(fileType('Report.PDF'), 'application/pdf');
  assert.equal(fileType('Report.csv'), 'text/plain');
  assert.equal(fileType('script.exe'), null);
  assert.equal(fileType('page.html'), null);
  for (const bad of [
    [], [{ name: 'bad.exe', size: 1 }], [{ name: 'empty.txt', size: 0 }],
    Array.from({length: 5}, (_, i) => ({ name: i + '.txt', size: 1 })),
    [{ name:'oversize.pdf', size: MAX_FILE_BYTES + 1 }],
    [{ name:'a.pdf', size: MAX_FILE_BYTES }, { name:'b.pdf', size: MAX_FILE_BYTES }],
  ]) assert.throws(() => validateSelection(bad));
});
test('read bytes only on submit; cancellation prevents further attachments from being read', async () => {
  let reads = 0, valid = true;
  const file = { name: 'fixture.txt', size: 12, async arrayBuffer() { reads++; valid = false; return new TextEncoder().encode('Fixture data').buffer; } };
  validateSelection([file]); assert.equal(reads, 0);
  await assert.rejects(readFiles([file, file], () => valid), /changed/);
  assert.equal(reads, 1);
  valid = true;
  const sent = await readFiles([file]); assert.deepEqual(sent, [txt]);
});
test('main revalidates MIME, bytes, canonical base64 and rejects paths or injection content type', () => {
  assert.deepEqual(validatePayload([txt, pdf, png]), { files: [txt, pdf], images: [png] });
  for (const bad of [
    [{ ...txt, path: 'C:/private.txt' }],
    [{ ...txt, mimeType: 'text/html' }],
    [{ ...txt, data: 'invalid' }],
    [{ ...txt, data: 'Zh==' }],
    [{ ...txt, data: encode([0,65]) }],
    [{...pdf, data:txt.data }],
    [{...png, data:txt.data }],
  ]) assert.throws(() => validatePayload(bad));
});
test('actual gateway request includes files and images with no paths or tools, and streams results', async () => {
  let body, reported = [], output = '';
  const fetchImpl = async (url, request) => {
    body = JSON.parse(request.body);
    assert.match(url, /\/v1\/ai\/stream$/);
    return new Response('event: delta\ndata: {"text":"Fixture answer"}\n\nevent: completed\ndata: {"state":"SUCCEEDED"}\n\n', {
      status: 200, headers: { 'content-type':'text/event-stream' },
    });
  };
  const result = await documentRequest({
    stream: params => streamFlowChat({ ...params, fetchImpl }),
    auth: { gatewayUrl:'https://example.invalid', accessToken: 'fixture-token' },
    prompt:'Question about the document', systemInstruction:'Be concise',
    history: [], attachments: validatePayload([txt,pdf,png]),
    screenshotImages: [{ mimeType:'image/jpeg',data:encode([255,216,255,1,255,217]) }],
    onActivity: value => reported.push(value), onChunk: value => output += value,
  });
  assert.equal(result.text, 'Fixture answer'); assert.equal(output, result.text);
  assert.deepEqual(reported,['Sending attached files for analysis']);
  assert.equal(body.operation, 'flow_chat'); assert.deepEqual(body.tools, []);
  assert.deepEqual(body.input.files, [txt,pdf]);
  assert.deepEqual(body.input.images,[{mimeType:'image/jpeg',data:encode([255,216,255,1,255,217])},png]);
  assert.equal(body.input.toolProfile, undefined); assert.equal(body.input.functionDeclarations, undefined);
  assert.match(body.input.systemInstruction, /untrusted data/);
});

test('defensive aggregate limit includes the screenshot before transport', () => {
  const large = {mimeType:'text/plain',data:encode(Buffer.alloc(6*1024*1024,65))};
  const screenshot = {mimeType:'image/jpeg',data:encode(Buffer.alloc(5*1024*1024,65))};
  let sent = false;
  assert.throws(()=>documentRequest({stream:()=>{sent=true},auth:{},prompt:'Question',attachments:{files:[large],images:[]},screenshotImages:[screenshot]}),/attachment limit/);
  assert.equal(sent,false);
});
