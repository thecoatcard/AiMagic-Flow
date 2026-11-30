const fs = require('fs');
const src = fs.readFileSync('flow-dist/flow-engine.js', 'utf8');
const lines = src.split('\n');
const hits = [];
lines.forEach((l, i) => {
  const t = l.trim();
  if (/finalizeTimeoutMs|quietMs|emptyMs|tailMs|new SttSession\(|geminiLiveConnect/.test(t)) {
    hits.push({ line: i + 1, text: t.slice(0, 140) });
  }
});
console.log(JSON.stringify(hits, null, 2));
