// Search's production implementation is shared by the page and the server.
// test_doc_tools.py separately exercises the browser's tool dispatch on a real PDF.
import assert from 'node:assert/strict';
import { execDocSearch } from '../web/js/tool-exec.js';

const st = { kind: 'pdf', pages: [
  'Copper the gauntlets on his hands. Väinamöinen asked the hero from the sea who he was. "I am a man as you see—small, but a mighty water-\nhero. I have come to fell the oak."',
  'The ﬁnal answer comes from Bayes’ theorem, as Section 42 explains. We start again from the prior.',
  'In many myths the divine child is abandoned and survives alone: an orphan in a hostile world. Such a child grows into a god.',
  'Nothing about that here. Gardens, weather and the price of bread in the infor-\nmation age.',
] };

function search(input) {
  const trail = [];
  const result = execDocSearch(input, { st, trail });
  assert.equal(result.error, undefined);
  return { text: result.parts.map(p => p.text).join(''), trail };
}

const multi = search({ queries: ['Väinämöinen', 'water-hero'] });
assert.equal(multi.text.split('———').length, 2);
assert.deepEqual(multi.trail.map(t => t.q), ['Väinämöinen', 'water-hero']);
assert.match(multi.text, /1 match for "Väinämöinen", on pages 1/);
assert.match(multi.text, /1 match for "water-hero", on pages 1/);
assert.match(multi.text, /mighty water- hero/);

// Legacy single query, ligatures, punctuation, case and broken lines.
assert.match(search({ query: 'final answer' }).text, /1 match for "final answer", on pages 2/);
const folded = search({ queries: ["Bayes' theorem", 'BAYES THEOREM', 'information'] });
assert.equal(folded.text.match(/1 match for/g)?.length, 3);
assert.match(search({ queries: ['art'] }).text, /No exact match|No matches/);
assert.doesNotMatch(search({ queries: ['Section 4.2'] }).text, /match for/);

const near = search({ queries: ['child divinity'] });
assert.match(near.text, /^No exact match for "child divinity"/);
assert.match(near.text, /\[p\. 3\].*divine/s);
assert.deepEqual(near.trail, [{ t: 'search', q: 'child divinity', n: 0, pages: [], near: [3] }]);
assert.match(search({ queries: ['orphaned gods'] }).text, /\[p\. 3\].*orphan/s);
assert.match(search({ queries: ['quantum chromodynamics'] }).text, /^No matches for "quantum chromodynamics"/);

assert.match(execDocSearch({ queries: ['  ', ''] }, { st, trail: [] }).error, /needs "queries"/);
const queries = Array.from({ length: 8 }, (_, i) => 'q' + i);
const capped = search({ queries });
assert.equal(capped.text.split('———').length, 6);
assert.match(capped.text, /Only the first 6/);
assert.deepEqual(capped.trail.map(t => t.q), queries.slice(0, 6));
