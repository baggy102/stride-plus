#!/usr/bin/env node
// 약관 원문(docs/legal/*.md)을 앱과 서버가 함께 쓰는 블록 목록으로 바꿔 두 곳에 쓴다.
//   node scripts/gen-legal-texts.js
// - 앱: apps/mobile/src/legal/legalTexts.ts — 약관 보기 화면(가입 2단계·설정)이 기기 안에서 바로 그린다(오프라인에서도 열림)
// - 서버: apps/server/src/legal/legal-texts.ts — GET /legal/:doc 공개 페이지(App Store 개인정보처리방침 URL 등)
// 원문을 고친 뒤 이 스크립트를 다시 돌린다. 두 앱의 테스트가 원문과 생성 파일이 같은지 확인한다.
//
// 지원하는 표기(약관 문서에 쓰는 만큼만): # 제목, ## 소제목, ### 작은 제목, - 목록(들여쓰기 2칸 이상이면 한 단계 안),
// 1. 번호 목록, | 표 |, **굵게**, 빈 줄로 나뉜 문단, <!-- 주석 -->(화면에 나오지 않음)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DOCS = [
  { key: 'terms', file: 'terms-of-service.md' },
  { key: 'privacy', file: 'privacy-policy.md' },
  { key: 'location', file: 'location-terms.md' },
];
const TARGETS = ['apps/mobile/src/legal/legalTexts.ts', 'apps/server/src/legal/legal-texts.ts'];

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
const isTableRule = (line) => /^\|?\s*:?-{3,}/.test(line.trim());

function parseLegalMarkdown(md) {
  const blocks = [];
  let paragraph = [];
  let table = null;
  let inComment = false;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ t: 'p', text: paragraph.join(' ') });
    paragraph = [];
  };
  const flushTable = () => {
    if (table) blocks.push(table);
    table = null;
  };

  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (inComment) {
      if (line.includes('-->')) inComment = false;
      continue;
    }
    if (line.trim().startsWith('<!--')) {
      if (!line.includes('-->')) inComment = true;
      continue;
    }
    if (line.trim().startsWith('|')) {
      flushParagraph();
      if (isTableRule(line)) continue;
      if (!table) table = { t: 'table', head: cells(line), rows: [] };
      else table.rows.push(cells(line));
      continue;
    }
    flushTable();
    if (line.trim() === '') {
      flushParagraph();
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      blocks.push({ t: `h${heading[1].length}`, text: heading[2].trim() });
      continue;
    }
    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
    const ordered = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
    if (bullet || ordered) {
      flushParagraph();
      const indent = (bullet ?? ordered)[1].length;
      blocks.push({
        t: 'li',
        depth: indent >= 2 ? 1 : 0,
        marker: ordered ? `${ordered[2]}.` : '•',
        text: (bullet ? bullet[2] : ordered[3]).trim(),
      });
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushTable();
  return blocks;
}

// 문서 머리의 「- 버전: 2026-12-14」를 읽는다(서버 LEGAL_VERSIONS·앱 legal.ts와 같아야 한다 — 테스트가 확인)
function readVersion(blocks) {
  const line = blocks.find((block) => block.t === 'li' && /^버전\s*:/.test(block.text));
  return line ? line.text.replace(/^버전\s*:\s*/, '').trim() : '';
}

function build() {
  const out = {};
  for (const doc of DOCS) {
    const md = fs.readFileSync(path.join(ROOT, 'docs/legal', doc.file), 'utf8');
    const blocks = parseLegalMarkdown(md);
    const title = blocks.find((block) => block.t === 'h1')?.text ?? '';
    out[doc.key] = { title, version: readVersion(blocks), blocks };
  }
  return out;
}

function render(content) {
  return [
    '// 자동 생성 파일 — 직접 고치지 않는다. 원문: docs/legal/*.md, 생성: node scripts/gen-legal-texts.js',
    'export type LegalKey = ' + DOCS.map((doc) => `'${doc.key}'`).join(' | ') + ';',
    'export type LegalBlock =',
    "  | { t: 'h1' | 'h2' | 'h3'; text: string }",
    "  | { t: 'p'; text: string }",
    "  | { t: 'li'; depth: 0 | 1; marker: string; text: string }",
    "  | { t: 'table'; head: string[]; rows: string[][] };",
    'export interface LegalDoc { title: string; version: string; blocks: LegalBlock[] }',
    '',
    `export const LEGAL_CONTENT: Record<LegalKey, LegalDoc> = ${JSON.stringify(content, null, 2)};`,
    '',
  ].join('\n');
}

if (require.main === module) {
  const content = build();
  const text = render(content);
  for (const target of TARGETS) {
    fs.mkdirSync(path.dirname(path.join(ROOT, target)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, target), text);
    console.log(`wrote ${target}`);
  }
  // 배포 전에 채워야 할 자리 — 화면에 보이는 「[확인 필요」만 센다(<!-- 주석 -->은 빼고)
  for (const doc of DOCS) {
    const left = JSON.stringify(content[doc.key].blocks).split('[확인 필요').length - 1;
    console.log(`${doc.file}: [확인 필요] ${left}곳`);
  }
}

module.exports = { parseLegalMarkdown, build, render, TARGETS };
