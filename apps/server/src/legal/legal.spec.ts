import { NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { LEGAL_CONTENT } from './legal-texts';
import { renderLegalPage } from './legal-html';
import { LegalController } from './legal.controller';
import { LEGAL_VERSIONS } from '../auth/legal-versions';
import { IS_PUBLIC_KEY } from '../common/public.decorator';

// 저장소 루트의 생성 스크립트(원문 docs/legal/*.md → 블록)
const generator = require('../../../../scripts/gen-legal-texts.js');

describe('약관 공개 페이지', () => {
  it('생성 파일이 원문(docs/legal)과 같다 — 다르면 node scripts/gen-legal-texts.js', () => {
    expect(generator.build()).toEqual(LEGAL_CONTENT);
  });

  it('문서 머리의 버전이 가입 동의 버전(LEGAL_VERSIONS)과 같다', () => {
    expect(LEGAL_CONTENT.terms.version).toBe(LEGAL_VERSIONS.terms);
    expect(LEGAL_CONTENT.privacy.version).toBe(LEGAL_VERSIONS.privacy);
    expect(LEGAL_CONTENT.location.version).toBe(LEGAL_VERSIONS.location);
  });

  it('원문의 꺾쇠는 태그가 되지 않고, **굵게**만 strong으로 바꾼다', () => {
    const blocks = generator.parseLegalMarkdown('# 제목\n\n<!-- 숨김 -->\n문단 <b>x</b> **강조**\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n- 하나\n   - 둘\n1. 셋');
    expect(blocks).toEqual([
      { t: 'h1', text: '제목' },
      { t: 'p', text: '문단 <b>x</b> **강조**' },
      { t: 'table', head: ['가', '나'], rows: [['1', '2']] },
      { t: 'li', depth: 0, marker: '•', text: '하나' },
      { t: 'li', depth: 1, marker: '•', text: '둘' },
      { t: 'li', depth: 0, marker: '1.', text: '셋' },
    ]);
    const html = renderLegalPage('privacy');
    expect(html).toContain('<html lang="ko">');
    expect(html).toContain(`<title>${LEGAL_CONTENT.privacy.title}</title>`);
    expect(html).not.toMatch(/<script/i);
  });

  it('로그인 없이 열리고, 모르는 문서는 404', () => {
    const controller = new LegalController();
    expect(controller.page('terms')).toContain(LEGAL_CONTENT.terms.title);
    expect(() => controller.page('secret')).toThrow(NotFoundException);
    expect(new Reflector().get(IS_PUBLIC_KEY, LegalController.prototype.page)).toBe(true);
  });
});
