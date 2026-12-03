const test = require('node:test');
const assert = require('node:assert/strict');
const { notesToText } = require('../updates');

test('turns GitHub release HTML into plain text', () => {
  const html = '<h2>What&#39;s Changed</h2><ul><li>Fix &amp; speed up</li><li>New <b>page</b></li></ul><script>x()</script>';
  const out = notesToText(html);
  assert.match(out, /What's Changed/);
  assert.match(out, /- Fix & speed up/);
  assert.match(out, /- New page/);
  assert.ok(!out.includes('<'));
});

test('joins a list of notes and handles empty input', () => {
  assert.equal(notesToText([{ version: '1', note: 'a' }, { version: '2', note: 'b' }]), 'a\n\nb');
  assert.equal(notesToText(null), '');
  assert.equal(notesToText(undefined), '');
});

test('limits very long notes', () => {
  assert.equal(notesToText('x'.repeat(10000)).length, 4000);
});
