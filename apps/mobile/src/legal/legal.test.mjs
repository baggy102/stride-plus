// node --test --experimental-strip-types 로 실행한다(package.json "test")
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { LEGAL_CONTENT } from './legalTexts.ts';
import { splitBold } from './inline.ts';
import { LEGAL_VERSIONS, LEGAL_DOCS } from '../config/legal.ts';

const require = createRequire(import.meta.url);
const generator = require('../../../../scripts/gen-legal-texts.js');

test('앱에 든 약관이 원문(docs/legal)과 같다 — 다르면 node scripts/gen-legal-texts.js', () => {
  assert.deepEqual(generator.build(), LEGAL_CONTENT);
});

test('약관 머리의 버전이 가입 때 보내는 버전과 같다', () => {
  for (const doc of LEGAL_DOCS) assert.equal(LEGAL_CONTENT[doc.key].version, LEGAL_VERSIONS[doc.key], doc.key);
});

test('**굵게** 조각 나누기 — 짝이 없는 **는 그대로', () => {
  assert.deepEqual(splitBold('앞 **강조** 뒤'), [
    { text: '앞 ', bold: false },
    { text: '강조', bold: true },
    { text: ' 뒤', bold: false },
  ]);
  assert.deepEqual(splitBold('별 ** 하나'), [{ text: '별 ** 하나', bold: false }]);
  assert.deepEqual(splitBold(''), []);
});
