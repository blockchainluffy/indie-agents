import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonBlock } from '../json-block.mjs';
import { parsePrecheck, parseCheck } from '../../implement/core.mjs';

/* A model quoted indie-chat's ```xlsx file fences inside a json string. The
   judge and the agent's check before implementing both cut the block at that
   fence and failed ("does not parse"); this is the case. */
const fenced = obj => 'I read the code.\n```json\n' + JSON.stringify(obj, null, 2) + '\n```\nDone.';

test('a json block whose strings contain ``` is read whole, the last block counts, broken blocks are errors', () => {
  assert.deepEqual(jsonBlock(fenced({ note: 'files come from ```xlsx and ```docx blocks' })).value, { note: 'files come from ```xlsx and ```docx blocks' });
  assert.equal(jsonBlock('```json\n{"a":1}\n```\nlater\n```json\n{"a":2}\n```').value.a, 2);
  assert.match(jsonBlock('no block').error, /no ```json block/);
  assert.match(jsonBlock('```json\n{"a": "```b\n').error, /does not parse/);
});

test("the agent's check before implementing and its independent check read answers that quote a fence", () => {
  const pre = parsePrecheck(fenced({ proceed: true, stillPresent: true, actionable: true, safe: true, reasons: ['only ```xlsx, ```docx and ```pdf exist'] }));
  assert.equal(pre.proceed, true);
  assert.deepEqual(pre.reasons, ['only ```xlsx, ```docx and ```pdf exist']);
  const check = parseCheck(fenced({ verified: true, testReproducesProblem: true, criteria: [{ id: 'AC1', met: true, why: 'the ```md export works' }], reasons: [] }));
  assert.equal(check.verified, true);
  assert.equal(check.criteria[0].why, 'the ```md export works');
  assert.match(parsePrecheck('```json\n{broken\n```').reasons[0], /does not parse/);
  assert.match(parsePrecheck('no answer').reasons[0], /gave no json verdict/);
  assert.match(parseCheck('no answer').reasons[0], /gave no json verdict/);
});
