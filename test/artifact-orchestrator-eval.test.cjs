'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('jszip');
const ExcelJS = require('exceljs');
const a = require('../chat-artifacts');
const { createArtifactBundle } = require('../chat-artifact-bundle');
const { planArtifactNews, collectArtifactNews } = require('../chat-artifact-news');
const { explicitPptxPalette } = require('../chat-artifact-palettes');

const summaryRows = [];
function recordMetric(scenario, row) {
  summaryRows.push({
    scenario,
    calls: row.calls ?? 0,
    retries: row.retries ?? 0,
    splits: row.splits ?? 0,
    resumedParts: row.resumedParts ?? 0,
    elapsedMs: row.elapsedMs ?? 0,
    bytes: row.bytes ?? 0,
    output: row.output ?? '',
  });
}

function makeJavaText(topic, minimum) {
  return Array.from(
    { length: Math.ceil(minimum / 19) },
    (_, i) => `${topic} example ${i}: Java programs illustrate behavior through a clear worked example with accurate method signatures, expected output and explanation.`
  ).join(' ');
}

function javaPartPlan(args, { omit = false, short = false } = {}) {
  const task = JSON.parse(args.text.split('\n')[0]);
  const assigned = omit ? task.assignedTopics.slice(0, 1) : task.assignedTopics;
  const sections = assigned.map((topic) => {
    const body = (short ? 'Too short' : makeJavaText(topic, Math.ceil(task.approximateWordTarget / assigned.length))).split(/\s+/);
    const paragraphs = Array.from({ length: Math.ceil(body.length / 180) }, (_, i) => body.slice(i * 180, (i + 1) * 180).join(' '));
    return {
      heading: topic,
      paragraphs: [
        ...paragraphs,
        '```java\npublic class Sample {\n    public static void main(String[] args) { System.out.println("Hello"); }\n}\n```',
      ],
      bullets: [`Interview question: explain ${topic}`],
    };
  });
  return { filename: 'Java.pdf', title: 'Java study notes', sections };
}

test('eval 1: 15–20 page Java PDF recovers missing heading/word floor and resumes via checkpoint without rerunning validated siblings', async () => {
  a.clearLongCheckpoints();
  const t0 = performance.now();
  const exact = 'Create a detailed 15\u201320 page PDF on Java covering core Java, OOP, collections, exceptions, generics, multithreading, streams, JVM internals. Use code examples and interview questions.';
  const expectedTopics = ['core Java', 'OOP', 'collections', 'exceptions', 'generics', 'multithreading', 'streams', 'JVM internals'];
  const scope = 'eval-java-pdf';
  const disk = new Map();
  const checkpointStore = {
    get: async (k) => disk.get(k),
    put: async (k, v) => disk.set(k, structuredClone(v)),
    remove: async (k) => disk.delete(k),
  };
  const store = a.makeStore({ owner: () => scope });

  let phase = 'fail-part-4';
  let totalCalls = 0;
  let retries = 0;
  let saves = 0;
  let finalPlan;
  const run1Topics = [];
  const run2Topics = [];

  const base = {
    format: 'pdf',
    prompt: exact,
    resumeScope: scope,
    currentScope: () => scope,
    checkpointStore,
    store: {
      create: async (raw, ext, opts) => {
        saves++;
        finalPlan = a.parsePlan(raw, ext);
        return store.create(raw, ext, opts);
      },
    },
  };

  // Run 1: part 2 fails once (missing heading), recovers on retry; part 4 interrupts after 3 validated parts are checkpointed.
  let part2FailedOnce = false;
  await assert.rejects(
    a.generateArtifact({
      ...base,
      stream: async (args) => {
        totalCalls++;
        const task = JSON.parse(args.text.split('\n')[0]);
        run1Topics.push(task.assignedTopics);
        if (phase === 'fail-part-4' && task.currentPart === 2 && !part2FailedOnce) {
          part2FailedOnce = true;
          retries++;
          return { text: JSON.stringify(javaPartPlan(args, { omit: true })) };
        }
        if (phase === 'fail-part-4' && task.assignedTopics.includes('streams')) {
          throw Object.assign(new Error('simulated interruption'), { code: 'PROVIDER_INTERRUPTED' });
        }
        return { text: JSON.stringify(javaPartPlan(args)), usage: { input_tokens: 100, output_tokens: 1000 } };
      },
    }),
    (err) => err.code === 'FLOW_ARTIFACT_GATEWAY_INTERRUPTED' && err.resumeParts === 3
  );
  assert.equal(saves, 0, 'no partial PDF saved before completion');

  // Run 2: resume from checkpoint; validated parts 1–3 MUST NOT rerun.
  phase = 'resume';
  const result = await a.generateArtifact({
    ...base,
    stream: async (args) => {
      totalCalls++;
      const task = JSON.parse(args.text.split('\n')[0]);
      run2Topics.push(task.assignedTopics);
      return { text: JSON.stringify(javaPartPlan(args)), usage: { input_tokens: 100, output_tokens: 1000 } };
    },
  });

  assert.equal(saves, 1);
  assert.equal(result.longDocument.resumedParts, 3);
  assert.deepEqual(run2Topics, [['streams'], ['JVM internals']]);
  assert.deepEqual(finalPlan.sections.map((s) => s.heading), expectedTopics);

  const file = await store.read(result.card.id);
  assert.equal(file.bytes.subarray(0, 5).toString(), '%PDF-');
  const pages = [...file.bytes.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  const pageCount = pages.length ? Math.max(...pages) : 0;
  assert.ok(pageCount >= 15 && pageCount <= 20, `unexpected Java PDF page count: ${pageCount}`);
  assert.equal(result.longDocument.actualPages,pageCount);
  assert.equal(result.longDocument.targetMet,true);

  recordMetric('1. Java 15-20p PDF (retry+resume)', {
    calls: totalCalls,
    retries,
    splits: result.orchestratorMetrics?.splits ?? 1,
    resumedParts: result.longDocument.resumedParts,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: file.bytes.length,
    output: `%PDF- (${pageCount} pages, ${finalPlan.sections.length} topics)`,
  });
  a.clearLongCheckpoints();
});

test('eval 2: 8–10 page Software Testing study guide generates real themed PDF with comparison table and code block', async () => {
  a.clearLongCheckpoints();
  const t0 = performance.now();
  const prompt = 'Create a downloadable 8\u201310 page PDF titled \u201cSoftware Testing Study Guide\u201d. Write substantive, non-repetitive beginner-friendly sections on test planning, unit tests, integration tests, end-to-end tests, test data, regression testing, accessibility testing, and reporting defects. Include one small comparison table and one short example code block. Use readable formatting, page numbers, and keep headings with their following text.';
  const scope = 'eval-testing-guide';
  const store = a.makeStore({ owner: () => scope });
  const topics = a.longDocumentSpec('pdf', prompt).topics;
  assert.equal(topics.length, 8);

  let calls = 0;
  let finalPlan;
  const result = await a.generateArtifact({
    format: 'pdf',
    prompt,
    resumeScope: scope,
    currentScope: () => scope,
    store: {
      create: async (raw, ext, opts) => {
        finalPlan = a.parsePlan(raw, ext);
        return store.create(raw, ext, opts);
      },
    },
    stream: async (args) => {
      calls++;
      const task = JSON.parse(args.text.split('\n')[0]);
      const sections = task.assignedTopics.map((topic) => {
        const body = Array.from(
          { length: Math.ceil(task.approximateWordTarget / task.assignedTopics.length / 17) },
          (_, i) => `${topic} case ${i} evaluates software behavior through a specific input, expected result, and observed result.`
        ).join(' ');
        const blocks = [
          { kind: 'prose', text: body },
          { kind: 'bullet', text: 'Verify expected and actual outcomes.' },
        ];
        if (topic === topics[0]) {
          blocks.push({ kind: 'table', headers: ['Level', 'Scope'], rows: [['Unit', 'Single function'], ['Integration', 'Connected modules']] });
        }
        if (topic === topics.at(-1)) {
          blocks.push({ kind: 'code', language: 'python', text: 'def test_add():\n    assert 1 + 1 == 2' });
        }
        return { heading: topic, blocks };
      });
      return {
        text: JSON.stringify({ filename: 'Guide.pdf', title: 'Software Testing Study Guide', sections }),
        usage: { input_tokens: 100, output_tokens: 500 },
      };
    },
  });

  assert.equal(result.card.name, 'Document-Software Testing Study Guide.pdf');
  assert.deepEqual(finalPlan.sections.map((s) => s.heading), topics);
  const file = await store.read(result.card.id);
  assert.equal(file.bytes.subarray(0, 5).toString(), '%PDF-');
  const pages = [...file.bytes.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  const pageCount = pages.length ? Math.max(...pages) : 0;
  assert.ok(pageCount >= 8 && pageCount <= 10, `unexpected guide page count: ${pageCount}`);
  assert.equal(result.longDocument.actualPages,pageCount);
  assert.equal(result.longDocument.targetMet,true);
  assert.equal(result.orchestratorMetrics.calls,calls);

  recordMetric('2. Testing guide 8-10p PDF', {
    calls,
    retries: result.orchestratorMetrics?.retries ?? 0,
    splits: result.orchestratorMetrics?.splits ?? 0,
    resumedParts: result.longDocument.resumedParts ?? 0,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: file.bytes.length,
    output: `%PDF- (${pageCount} pages, ${finalPlan.sections.length} topics)`,
  });
  a.clearLongCheckpoints();
});

test('eval 3: 100–150 slide synthetic deck builds exact 125-slide native PPTX in bounded groups', async () => {
  a.clearLongCheckpoints();
  const t0 = performance.now();
  const prompt = 'Create a comprehensive PowerPoint presentation titled "Systems Architecture Course".\nTarget approximately 100\u2013150 slides.\nUse forest theme.\n' +
    Array.from({ length: 12 }, (_, i) => `### Module ${i + 1}: Subject ${i + 1}\n- Core concept ${i + 1}\n- Practical example ${i + 1}`).join('\n\n');
  const store = a.makeStore({ owner: () => 'eval-long-pptx' });
  let calls = 0;
  let maxGroupSlides = 0;

  const result = await a.generateArtifact({
    format: 'pptx',
    prompt,
    guidance: '',
    store,
    stream: async (params) => {
      calls++;
      const ctx = JSON.parse(params.text.split('\nGenerate only this assigned slide group.')[0]);
      const [first, last] = ctx.slideRange;
      const count = last - first + 1;
      maxGroupSlides = Math.max(maxGroupSlides, count);
      return {
        text: JSON.stringify({
          filename: 'course.pptx',
          title: 'Systems Architecture Course',
          theme: 'forest',
          slides: Array.from({ length: count }, (_, i) => ({
            title: `Lesson ${first + i}`,
            body: `${ctx.group} detailed explanation ${first + i}${i === 0 ? ` — ${ctx.assignedTopics.join(' ')}` : ''}`,
            notes: `Notes ${first + i}`,
          })),
        }),
      };
    },
  });

  assert.ok(maxGroupSlides <= 10, `group exceeded cap of 10 slides: ${maxGroupSlides}`);
  assert.equal(result.card.slideCount, 125);
  const file = await store.read(result.card.id);
  assert.deepEqual([...file.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const zip = await JSZip.loadAsync(file.bytes);
  const slideFiles = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  assert.equal(slideFiles.length, 125);

  recordMetric('3. Synthetic 125-slide PPTX', {
    calls,
    retries: result.orchestratorMetrics?.retries ?? 0,
    splits: result.orchestratorMetrics?.splits ?? 0,
    resumedParts: result.longPptx?.resumedParts ?? 0,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: file.bytes.length,
    output: `PK.. (${slideFiles.length} slides, ${result.longPptx?.parts ?? calls} parts)`,
  });
});

test('eval 4: exact 2-slide and 5-slide PPTX preserve fast one-shot path with zero extra artifacts', async () => {
  for (const count of [2, 5]) {
    const t0 = performance.now();
    const store = a.makeStore({ owner: () => `eval-short-${count}` });
    let calls = 0;
    let saves = 0;
    const result = await a.generateArtifact({
      format: 'pptx',
      prompt: `Create an exact ${count}-slide PowerPoint presentation on HTTP caching.`,
      store: {
        create: async (raw, ext, opts) => {
          saves++;
          return store.create(raw, ext, opts);
        },
      },
      stream: async () => {
        calls++;
        return {
          text: JSON.stringify({
            filename: `HTTP-${count}.pptx`,
            title: 'HTTP Caching',
            theme: 'teal',
            slides: Array.from({ length: count }, (_, i) => ({
              title: `Caching Slide ${i + 1}`,
              body: `Cache-Control guidance point ${i + 1}.`,
            })),
          }),
        };
      },
    });

    assert.equal(calls, 1, 'short deck must use one-shot path');
    assert.equal(saves, 1, 'must save exactly one artifact');
    assert.equal(result.longPptx, undefined);
    assert.equal(result.card.slideCount, count);
    const file = await store.read(result.card.id);
    assert.deepEqual([...file.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    const zip = await JSZip.loadAsync(file.bytes);
    const slideFiles = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
    assert.equal(slideFiles.length, count);

    recordMetric(`4. One-shot ${count}-slide PPTX`, {
      calls,
      elapsedMs: Math.round(performance.now() - t0),
      bytes: file.bytes.length,
      output: `PK.. (${slideFiles.length} slides, 1 file)`,
    });
  }
});

test('eval 5: PPT+PDF bundle produces exact mirror PDF derived from PPTX without regenerating a second deck', async () => {
  const t0 = performance.now();
  const prompt = 'Create a downloadable 4-slide PowerPoint presentation on API rate limiting and also provide a PDF version of the presentation.';
  const route = a.routeFiles(prompt);
  assert.ok(route && route.formats.includes('pptx'));
  const scope = 'eval-bundle';
  const store = a.makeStore({ owner: () => scope });
  const bundle = createArtifactBundle({
    formats: route.formats,
    deliverables: route.deliverables || [
      { kind: 'pptx', role: 'primary' },
      { kind: 'pdf', role: 'dependent', relationship: 'mirror' },
    ],
    scope,
    prompt,
    store,
    currentScope: () => scope,
  });

  let calls = 0;
  let pptxSaves = 0;
  const result = await a.generateArtifact({
    format: 'pptx',
    prompt,
    resumeScope: scope,
    currentScope: () => scope,
    store: {
      create: async (raw, ext, opts) => {
        if (ext === 'pptx') pptxSaves++;
        return store.create(raw, ext, opts);
      },
    },
    stream: async () => {
      calls++;
      return {
        text: JSON.stringify({
          filename: 'Rate-Limiting.pptx',
          title: 'API Rate Limiting',
          theme: 'navy',
          slides: Array.from({ length: 4 }, (_, i) => ({
            title: `Strategy ${i + 1}`,
            body: `Rate limiting pattern ${i + 1}: token bucket and leaky bucket overview.`,
          })),
        }),
      };
    },
  });

  assert.equal(pptxSaves, 1);
  bundle.remember(result.card);
  const derived = await bundle.complete();
  const pdf = derived.find((c) => c.format === 'pdf');
  assert.ok(pdf, 'expected derived PDF in bundle');
  assert.equal(pdf.derivedFrom, result.card.id);
  assert.equal(pptxSaves, 1, 'bundle must not regenerate PPTX');

  const pptxFile = await store.read(result.card.id);
  const pdfFile = await store.read(pdf.id);
  assert.deepEqual([...pptxFile.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  assert.equal(pdfFile.bytes.subarray(0, 5).toString(), '%PDF-');
  const pageCount = (pdfFile.bytes.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
  assert.equal(pageCount, 4);

  recordMetric('5. PPT+PDF exact bundle', {
    calls,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: pptxFile.bytes.length + pdfFile.bytes.length,
    output: `PK.. (4 slides) + %PDF- (${pageCount} pages)`,
  });
});

test('eval 6: custom cream/burgundy/olive HEX palette is preserved identically in PPTX XML and SVG preview', async () => {
  const t0 = performance.now();
  const expectedPalette = {
    background: 'FAF3E0',
    surface: 'F1E4C3',
    accent: '6B1D2A',
    secondaryAccent: '4A5D23',
    text: '2B1B17',
    muted: '5C4D42',
    error: 'B3261E',
  };
  const prompt = [
    'Create a downloadable 2-slide PowerPoint presentation about Editorial Typography.',
    `- Primary background: Warm cream #${expectedPalette.background}`,
    `- Secondary background: Parchment #${expectedPalette.surface}`,
    `- Primary accent: Burgundy #${expectedPalette.accent}`,
    `- Secondary accent: Olive #${expectedPalette.secondaryAccent}`,
    `- Primary text: Espresso #${expectedPalette.text}`,
    `- Secondary text: Taupe #${expectedPalette.muted}`,
    `- Error indicators: Crimson #${expectedPalette.error}`,
  ].join('\n');

  assert.deepEqual(explicitPptxPalette(prompt), expectedPalette);
  const store = a.makeStore({ owner: () => 'eval-custom-palette' });
  let calls = 0;
  const result = await a.generateArtifact({
    format: 'pptx',
    prompt,
    store,
    stream: async () => {
      calls++;
      return {
        text: JSON.stringify({
          filename: 'Typography.pptx',
          title: 'Editorial Typography',
          theme: 'navy', // must be overridden by explicit user palette
          slides: [
            { title: 'Hierarchy', body: 'Clear optical sizing and balanced leading.', bullets: ['Headings', 'Body'] },
            { title: 'Contrast', body: 'Ensure foreground and background remain legible.', bullets: ['Cream', 'Burgundy'] },
          ],
        }),
      };
    },
  });

  const file = await store.read(result.card.id);
  const zip = await JSZip.loadAsync(file.bytes);
  const slide1Xml = await zip.file('ppt/slides/slide1.xml').async('string');
  for (const hex of ['FAF3E0', 'F1E4C3', '6B1D2A', '4A5D23', '2B1B17', '5C4D42']) {
    assert.ok(slide1Xml.includes(`val="${hex}"`), `missing custom HEX #${hex} in slide1.xml`);
  }
  const svg = Buffer.from(store.preview(result.card.id, 0).svgDataUrl.split(',')[1], 'base64').toString();
  assert.ok(svg.includes('#FAF3E0') && svg.includes('#6B1D2A') && svg.includes('#4A5D23'));

  recordMetric('6. Custom HEX palette PPTX', {
    calls,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: file.bytes.length,
    output: 'PK.. (2 slides, cream/burgundy/olive verified)',
  });
});

test('eval 7: source-grounded dated news PPT preserves exact publisher URLs and publication dates', async () => {
  const t0 = performance.now();
  const prompt = "create a ppt having detailed presentation on today's news from india to world and make sure it has proper news not only headlines";
  const todayIso = new Date().toISOString();
  const newsPlan = planArtifactNews(a.routeFiles(prompt).query, prompt);
  const india = {
    title: 'India Parliament approves national education funding package',
    url: 'https://news.google.com/rss/articles/EVALINDIASTORY1234567890A',
    publisher: 'Example India Daily',
    publisherHost: 'example.org',
    publishedAt: todayIso,
    source: 'Google News RSS',
  };
  const world = {
    title: 'World leaders agree new international climate finance framework',
    url: 'https://news.google.com/rss/articles/EVALWORLDSTORY1234567890B',
    publisher: 'Global News Desk',
    publisherHost: 'global.example.org',
    publishedAt: todayIso,
    source: 'Google News RSS',
  };
  const indiaUrl = 'https://example.org/news/india-parliament-approves-education-funding-123456';
  const worldUrl = 'https://global.example.org/news/world-leaders-agree-climate-finance-234567';

  const collected = await collectArtifactNews(newsPlan, {
    search: async (q) => (q.includes('India') ? [india] : [world]),
    lookup: async (q) => (q.includes('Parliament')
      ? [{ title: india.title, url: indiaUrl, snippet: 'The bill funds rural schools and teacher training over three years.' }]
      : [{ title: world.title, url: worldUrl, snippet: 'Members agreed to annual reporting requirements and financing safeguards.' }]),
  });
  assert.equal(collected.evidence.length, 2);

  const store = a.makeStore({ owner: () => 'eval-news-pptx' });
  let calls = 0;
  const result = await a.generateEvidenceArtifact({
    format: 'pptx',
    prompt,
    evidence: collected.evidence,
    store,
    stream: async () => {
      calls++;
      return {
        text: JSON.stringify({
          filename: 'Daily-News.pptx',
          title: 'Daily News Briefing',
          theme: 'navy',
          slides: [
            { title: 'India Education Bill', body: 'Funds rural schools and teacher training [S1].' },
            { title: 'Climate Finance Pact', body: 'Annual reporting requirements agreed [S2].' },
          ],
        }),
      };
    },
  });

  const file = await store.read(result.card.id);
  assert.deepEqual([...file.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const zip = await JSZip.loadAsync(file.bytes);
  const allXml = (await Promise.all(
    Object.keys(zip.files)
      .filter((p) => /^ppt\/(slides|notesSlides)\/.*\.xml$/.test(p))
      .map((p) => zip.file(p).async('string'))
  )).join('\n');
  assert.ok(allXml.includes(indiaUrl), 'missing exact India article URL');
  assert.ok(allXml.includes(worldUrl), 'missing exact World article URL');
  assert.ok(allXml.includes('Published: '+todayIso), 'missing ISO publication date in generated PPTX notes');
  const slideXml=(await Promise.all(Object.keys(zip.files).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).map(p=>zip.file(p).async('string')))).join('\n');
  assert.ok(slideXml.includes('Published: '+todayIso),'publication date must also be visible on source slide');
  // Native renderer wraps a long URL into several adjacent text runs.
  // Reassemble the runs instead of mistaking OOXML layout for missing text.
  const visibleText=[...slideXml.matchAll(/<a:t>(.*?)<\/a:t>/g)].map(m=>m[1]).join('');
  assert.ok(visibleText.includes(indiaUrl)&&visibleText.includes(worldUrl),'exact URLs must be visible on source slides');
  assert.ok(slideXml.includes(india.publisher)&&slideXml.includes(world.publisher),'publisher must be visible on source slide');

  // Verify the deterministic local news PPT composer preserves BOTH exact URLs AND publication dates.
  const { newsExcerptPptPlan } = require('../chat-artifact-news');
  const localPlan = a.parsePlan(JSON.stringify(newsExcerptPptPlan(collected.evidence, collected.missing)), 'pptx');
  const localBytes = await a.renderBuffer(localPlan, 'pptx');
  a.verifyMagic(localBytes, 'pptx');
  const localZip = await JSZip.loadAsync(localBytes);
  const localAllXml = (await Promise.all(
    Object.keys(localZip.files)
      .filter((p) => /^ppt\/(slides|notesSlides)\/.*\.xml$/.test(p))
      .map((p) => localZip.file(p).async('string'))
  )).join('\n');
  assert.ok(localAllXml.includes(indiaUrl), 'missing exact India URL in local news PPTX');
  assert.ok(localAllXml.includes(worldUrl), 'missing exact World URL in local news PPTX');
  assert.ok(localAllXml.includes(todayIso.slice(0, 10)), 'missing ISO publication date in local news PPTX');

  recordMetric('7. Dated news PPTX', {
    calls,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: file.bytes.length,
    output: `PK.. (${result.card.slideCount} slides + local ${localPlan.slides.length} slides, URLs+date)`,
  });
});

test('eval 8: honest XLSX export produces static numeric cells, no invented charts, and Export limitations sheet', async () => {
  const t0 = performance.now();
  const prompt = 'Create a downloadable XLSX workbook with Inputs and Comparison sheets, actual Excel formulas, and an embedded chart comparing Basic and Growth cloud costs.';
  const plan = {
    filename: 'Cloud-Budget.xlsx',
    title: 'Cloud Budget Comparison',
    theme: 'teal',
    sheets: [
      { name: 'Inputs', headers: ['Metric', 'Basic', 'Growth'], rows: [['Instances', 2, 4], ['Hours', 720, 720]] },
      { name: 'Comparison', headers: ['Item', 'Basic', 'Growth'], rows: [['Monthly USD', 164.1, 309.6], ['Annual USD', 1969.2, 3715.2]] },
    ],
  };

  const store = a.makeStore({ owner: () => 'eval-xlsx' });
  let calls = 0;
  const result = await a.generateArtifact({
    format: 'xlsx',
    prompt,
    store: {
      create: (raw, ext, opts) => store.create(a.annotateArtifactLimitations(raw, ext, prompt), ext, opts),
    },
    stream: async () => {
      calls++;
      return { text: JSON.stringify(plan) };
    },
  });

  const file = await store.read(result.card.id);
  assert.deepEqual([...file.bytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(file.bytes);
  const comparison = workbook.getWorksheet('Comparison');
  assert.equal(comparison.getCell('B2').value, 164.1);
  assert.equal(comparison.getCell('C2').formula, undefined, 'must not fabricate formulas');
  const disclosure = workbook.getWorksheet('Export limitations');
  assert.ok(disclosure, 'Export limitations worksheet must exist');
  assert.match(String(disclosure.getCell('B2').value), /static numeric cells/);
  assert.match(String(disclosure.getCell('B3').value), /no embedded Excel chart/);
  const zip = await JSZip.loadAsync(file.bytes);
  assert.ok(!Object.keys(zip.files).some((p) => /^xl\/charts\//.test(p)), 'must not invent charts');

  recordMetric('8. Honest XLSX limitations', {
    calls,
    elapsedMs: Math.round(performance.now() - t0),
    bytes: file.bytes.length,
    output: 'PK.. (3 sheets incl. Export limitations, 0 charts)',
  });
});

test.after(() => {
  if (!summaryRows.length) return;
  console.log('\n=== Stage 4 Artifact Evaluation Summary ===');
  console.table(summaryRows);
});
