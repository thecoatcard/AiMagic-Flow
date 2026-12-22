const assert = require('node:assert/strict');
const test = require('node:test');
const {
  isStockPriceIntent,
  extractStockTicker,
  fetchYahooStockQuote,
  parseDuckDuckGoHtml,
  searchDuckDuckGo,
  isNativeSearchUnavailable,
  runChatWithWebSearch,
} = require('../chat-web-search');

test('recognizes stock price requests and resolves symbols from company names and Yahoo links', () => {
  assert.equal(isStockPriceIntent('Current market EPAM Systems current stock price'), true);
  assert.equal(extractStockTicker('Current market EPAM Systems current stock price'), 'EPAM');
  assert.equal(extractStockTicker('What is the current price? https://finance.yahoo.com/quote/EPAM/'), 'EPAM');
});

test('recognizes lower-case, speech-transcribed EPAM stock price prompts', () => {
  const prompt = 'todays epam stock prize';
  assert.equal(isStockPriceIntent(prompt), true);
  assert.equal(extractStockTicker(prompt), 'EPAM');
});

test('uses the live quote path for a lower-case EPAM stock price prompt', async () => {
  const quote = { symbol: 'EPAM', name: 'EPAM Systems, Inc.', price: 163.83, currency: 'USD', session: 'Regular session', url: 'https://finance.yahoo.com/quote/EPAM/' };
  let requestedSymbol;
  const result = await runChatWithWebSearch({
    model: 'custom-model', prompt: 'todays epam stock prize', contents: [], systemInstruction: 'Answer clearly.',
    capabilities: new Map([['custom-model', false]]),
    callTool: async (name, args) => {
      assert.equal(name, 'get_stock_quote');
      requestedSymbol = args.symbol;
      return { quote, sources: [{ title: 'EPAM quote', url: quote.url }] };
    },
    generateStream: async (request) => {
      assert.match(request.systemInstruction, /Current quote data/);
      return (async function* () { yield { text: 'EPAM is $163.83.' }; })();
    },
  });
  assert.equal(requestedSymbol, 'EPAM');
  assert.equal(result.quote, quote);
  assert.equal(result.text, 'EPAM is $163.83.');
});

test('fetches and normalizes a structured Yahoo quote for the exact-price answer', async () => {
  let requested;
  const quote = await fetchYahooStockQuote('epam', {
    now: () => Date.parse('2026-11-29T12:00:00Z'),
    fetchImpl: async (url, options) => {
      requested = { url, options };
      return {
        ok: true,
        json: async () => ({ chart: { result: [{
          meta: {
            symbol: 'EPAM', longName: 'EPAM Systems, Inc.', currency: 'USD', marketState: 'CLOSED',
            regularMarketPrice: 163.83, regularMarketTime: 1795813200,
          },
          timestamp: [1795813000],
          indicators: { quote: [{ close: [163.83] }] },
        }] } }),
      };
    },
  });
  assert.match(requested.url, /query1\.finance\.yahoo\.com\/v8\/finance\/chart\/EPAM/);
  assert.equal(requested.options.headers.accept, 'application/json');
  assert.deepEqual({ price: quote.price, session: quote.session, symbol: quote.symbol }, {
    price: 163.83, session: 'Latest close', symbol: 'EPAM',
  });
  assert.equal(quote.url, 'https://finance.yahoo.com/quote/EPAM/');
});

test('parses DuckDuckGo results into safe links and plain text snippets', () => {
  const html = '<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fnews&amp;rut=x">Example &amp; News</a><a class="result__snippet">A <b>fresh</b> result.</a></div>';
  assert.deepEqual(parseDuckDuckGoHtml(html), [{
    title: 'Example & News',
    url: 'https://example.com/news',
    snippet: 'A fresh result.',
  }]);
  assert.deepEqual(parseDuckDuckGoHtml('<div class="result"><a class="result__a" href="javascript:alert(1)">unsafe</a></div>'), []);
});

test('DuckDuckGo search uses the bounded query and supports injected fetch', async () => {
  let requested;
  const results = await searchDuckDuckGo('latest weather', {
    fetchImpl: async (url, options) => {
      requested = { url, options };
      return { ok: true, text: async () => '<div class="result"><a class="result__a" href="https://weather.example/">Forecast</a></div>' };
    },
  });
  assert.match(requested.url, /duckduckgo\.com\/html/);
  assert.equal(requested.options.headers.accept, 'text/html');
  assert.equal(results[0].title, 'Forecast');
});

test('uses native Google Search only when a model is explicitly marked for it', async () => {
  const capabilities = new Map([['gemini-test', true]]);
  const sent = [];
  const activity = [];
  const result = await runChatWithWebSearch({
    model: 'gemini-test', prompt: 'What is the latest photosynthesis research?', contents: [], capabilities,
    generateStream: async (request) => {
      assert.deepEqual(request.tools, [{ googleSearch: {} }]);
      return (async function* () {
        yield { text: 'Plants convert light.', candidates: [{ groundingMetadata: { groundingChunks: [{ web: { title: 'Source', uri: 'https://example.com' } }] } }] };
      })();
    },
    sendText: (text) => sent.push(text),
    onActivity: (message) => activity.push(message),
  });
  assert.equal(result.text, 'Plants convert light.');
  assert.deepEqual(result.sources, [{ title: 'Source', url: 'https://example.com' }]);
  assert.equal(capabilities.get('gemini-test'), true);
  assert.deepEqual(sent, ['Plants convert light.']);
  assert.match(activity.join(' | '), /Google Search returned 1 result/);
});

test('uses DuckDuckGo by default and never asks Google Search', async () => {
  const capabilities = new Map();
  let nativeCalls = 0;
  let fallbackCalls = 0;
  let toolExecutions = 0;
  const activity = [];
  const result = await runChatWithWebSearch({
    model: 'custom-model', prompt: 'What is the latest release?', contents: [], systemInstruction: 'Answer helpfully.', capabilities,
    generateStream: async (request) => {
      nativeCalls++;
      assert.equal(request.tools, undefined);
      fallbackCalls++;
      assert.match(request.systemInstruction, /Fresh web search results/);
      return (async function* () { yield { text: 'Version 4 is current.' }; })();
    },
    generateToolCall: async () => { throw new Error('Function calling is not part of this fallback.'); },
    callTool: async (name, args) => {
      toolExecutions++;
      assert.equal(name, 'web_search');
      assert.equal(args.query, 'latest release');
      return { results: [{ title: 'Release notes', url: 'https://release.example/releases/v4', snippet: 'Version 4' }], sources: [{ title: 'Release notes', url: 'https://release.example/releases/v4' }] };
    },
    onActivity: (message) => activity.push(message),
  });
  assert.equal(nativeCalls, 1);
  assert.equal(fallbackCalls, 1);
  assert.equal(toolExecutions, 1);
  assert.equal(capabilities.get('custom-model'), undefined);
  assert.equal(result.searchProvider, 'DuckDuckGo');
  assert.equal(result.text, 'Version 4 is current.');
  assert.equal(result.sources[0].title, 'Release notes');
  assert.match(activity.join(' | '), /Searching DuckDuckGo/);
  assert.doesNotMatch(activity.join(' | '), /Google/);
});

test('falls back to DuckDuckGo when native Google Search is throttled before answer text', async () => {
  const capabilities = new Map([['gemini-test', true]]);
  const activity = [];
  let modelCalls = 0;
  const result = await runChatWithWebSearch({
    model: 'gemini-test', prompt: 'What is the latest release?', contents: [], capabilities,
    generateStream: async (request) => {
      modelCalls++;
      if (request.tools) throw new Error('429 RESOURCE_EXHAUSTED: Google Search grounding quota exceeded.');
      assert.match(request.systemInstruction, /Fresh web search results/);
      return (async function* () { yield { text: 'Version 4 is current.' }; })();
    },
    callTool: async (name) => {
      assert.equal(name, 'web_search');
      return { results: [{ title: 'Release notes', url: 'https://release.example/releases/v4', snippet: 'Version 4' }], sources: [{ title: 'Release notes', url: 'https://release.example/releases/v4' }] };
    },
    onActivity: (message) => activity.push(message),
  });
  assert.equal(modelCalls, 2);
  assert.equal(result.text, 'Version 4 is current.');
  assert.equal(result.searchProvider, 'DuckDuckGo');
  assert.equal(result.sources[0].url, 'https://release.example/releases/v4');
  assert.equal(capabilities.get('gemini-test'), true);
  assert.match(activity.join(' | '), /retrying with DuckDuckGo/);
});

test('keeps the Gemini quota error when the model is rate limited with or without native search', async () => {
  let calls = 0;
  await assert.rejects(runChatWithWebSearch({
    model: 'gemini-test', prompt: 'What is the latest release?', contents: [], capabilities: new Map([['gemini-test', true]]),
    generateStream: async () => {
      calls++;
      throw new Error('429 RESOURCE_EXHAUSTED');
    },
    callTool: async () => ({ results: [], sources: [] }),
  }), /429 RESOURCE_EXHAUSTED/);
  assert.equal(calls, 2);
});

test('answers from model knowledge when fallback search itself fails', async () => {
  const activity = [];
  const result = await runChatWithWebSearch({
    model: 'custom-model', prompt: 'What is the latest release?', contents: [], systemInstruction: 'Answer helpfully.',
    capabilities: new Map([['custom-model', false]]),
    generateStream: async (request) => {
      assert.equal(request.tools, undefined);
      assert.doesNotMatch(request.systemInstruction, /Fresh web search results/);
      return (async function* () { yield { text: 'I can answer from general knowledge.' }; })();
    },
    callTool: async () => { throw new Error('DuckDuckGo search returned HTTP 429.'); },
    onActivity: (message) => activity.push(message),
  });
  assert.equal(result.text, 'I can answer from general knowledge.');
  assert.equal(result.searchProvider, null);
  assert.match(activity.join(' | '), /Web search is unavailable; answering from model knowledge/);
});

test('does not search stable general questions without a freshness intent', async () => {
  let toolExecutions = 0;
  const result = await runChatWithWebSearch({
    model: 'custom-model', prompt: 'Explain photosynthesis', contents: [], capabilities: new Map(),
    generateStream: async (request) => {
      assert.equal(request.tools, undefined);
      return (async function* () { yield { text: 'Plants convert light into chemical energy.' }; })();
    },
    generateToolCall: async () => { throw new Error('No tool call expected.'); },
    callTool: async () => { toolExecutions++; return {}; },
  });
  assert.equal(result.text, 'Plants convert light into chemical energy.');
  assert.equal(toolExecutions, 0);
});

test('fetches a structured stock quote before answering a stock-price request', async () => {
  const quote = { symbol: 'EPAM', name: 'EPAM Systems, Inc.', price: 163.83, currency: 'USD', session: 'Latest close', url: 'https://finance.yahoo.com/quote/EPAM/' };
  let toolName;
  const result = await runChatWithWebSearch({
    model: 'gemini-test', prompt: 'What is EPAM current stock price?', contents: [], capabilities: new Map(),
    generateStream: async (request) => {
      assert.equal(request.tools, undefined);
      assert.match(request.systemInstruction, /163.83/);
      return (async function* () { yield { text: 'EPAM is $163.83 at the latest close.' }; })();
    },
    callTool: async (name, args) => {
      toolName = name;
      assert.equal(args.symbol, 'EPAM');
      return { quote, sources: [{ title: 'EPAM Systems quote', url: quote.url }] };
    },
  });
  assert.equal(toolName, 'get_stock_quote');
  assert.deepEqual(result.quote, quote);
  assert.equal(result.text, 'EPAM is $163.83 at the latest close.');
  assert.equal(result.sources[0].url, quote.url);
});
test('does not retry after partial streamed output', async () => {
  let calls = 0;
  await assert.rejects(runChatWithWebSearch({
    model: 'model', prompt: 'latest release', contents: [], capabilities: new Map(),
    generateStream: async () => {
      calls++;
      return (async function* () { yield { text: 'Partial answer' }; throw new Error('stream interrupted'); })();
    },
    sendText() {}, search: async () => [],
  }), /stream interrupted/);
  assert.equal(calls, 1);
});

test('preserves an unknown outcome before a first token without retrying search', async () => {
  let calls = 0;
  const error = Object.assign(new Error('Unconfirmed'), { code: 'OUTCOME_UNKNOWN' });
  await assert.rejects(runChatWithWebSearch({
    model: 'model', prompt: 'latest release', contents: [], capabilities: new Map(),
    generateStream: async () => { calls++; throw error; },
  }), (actual) => actual === error);
  assert.equal(calls, 1);
});

test('DuckDuckGo bot challenge is reported as a block, not as "no results"', async () => {
  const challenge = '<div class="anomaly-modal__mask">Unfortunately, bots use DuckDuckGo too.</div>';
  await assert.rejects(
    searchDuckDuckGo('latest node release', { fetchImpl: async () => new Response(challenge, { status: 202 }) }),
    /limiting automated searches/,
  );
  await assert.rejects(
    searchDuckDuckGo('latest node release', { fetchImpl: async () => new Response(challenge, { status: 200 }) }),
    /limiting automated searches/,
  );
  const ok = await searchDuckDuckGo('x', {
    fetchImpl: async () => new Response('<div class="result"><a class="result__a" href="https://a.example/">A</a></div>', { status: 200 }),
  });
  assert.equal(ok.length, 1);
});

test('ordinary current information on the default path never invokes Google Search', async () => {
  const tools = [];
  const result = await runChatWithWebSearch({
    model: 'gemini-test', prompt: "today's weather forecast", contents: [], capabilities: new Map(),
    generateStream: async (request) => {
      tools.push(request.tools);
      return (async function* () { yield { text: 'Here is the news.' }; })();
    },
    callTool: async () => ({ results: [{ title: 'Weather forecast', url: 'https://weather.example/forecast/today', snippet: 'Today' }], sources: [{ title: 'Weather forecast', url: 'https://weather.example/forecast/today' }] }),
  });
  assert.deepEqual(tools, [undefined]);
  assert.equal(result.searchProvider, 'DuckDuckGo');
});


test('native Google tool event reports only actual provider grounding once',async()=>{
  let observed=0;
  const common={model:'native',prompt:'latest weather in Delhi',contents:[],systemInstruction:'Answer clearly.',
    capabilities:new Map([['native',true]]),onGrounding:()=>observed++};
  await runChatWithWebSearch({...common,generateStream:async()=> (async function*(){yield {text:'No evidence'};})()});
  assert.equal(observed,0);
  await runChatWithWebSearch({...common,generateStream:async()=> (async function*(){
    const candidates=[{groundingMetadata:{groundingChunks:[{web:{title:'Source',uri:'https://example.com/article'}}]}}];
    yield {text:'Fresh answer.',candidates}; yield {candidates};
  })()});
  assert.equal(observed,1);
});
