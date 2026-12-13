// Read local Flow timing events only. Print aggregates without audio, text, tokens or identifiers.
const fs = require('node:fs');
const { createInterface } = require('node:readline');

function stats(turns) {
  function distribution(rows, field) {
    const values = rows.map(r => r[field]).filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
    const at = q => values[Math.ceil(values.length * q) - 1] ?? null;
    return { count: values.length, p50: at(0.5), p95: at(0.95) };
  }
  const count = f => turns.filter(f).length;
  const pasted = turns.filter(t => t.action === 'paste' && t.outcome === 'done');
  return {
    turns: turns.length, errors: count(t => t.outcome === 'error'), copyOffered: count(t => t.copy),
    retryOffered: count(t => t.retry), replayed: count(t => t.replayed), fallback: count(t => t.fallback),
    firstPcmMs: distribution(turns, 'firstPcmMs'), readyMs: distribution(turns, 'readyMs'),
    releaseToPasteDispatchMs: distribution(pasted, 'releaseMs'),
  };
}

async function report(file) {
  if (!file) throw new Error('Provide the path to flow-debug.log');
  const lines = createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  const turns = [];
  for await (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row?.event === 'voice-turn' && row.kind === 'dictate') turns.push(row);
  }
  console.log(JSON.stringify(stats(turns), null, 2));
}
if (require.main === module) report(process.argv[2]).catch(err => {
  console.error('Cannot read local timing log.', err.code || 'Supply a file path.');
  process.exitCode = 1;
});
module.exports = { stats };
