import { Controller, Get, Header, NotFoundException, Param } from '@nestjs/common';
import { Public } from '../common/public.decorator';
import { LEGAL_KEYS, renderLegalPage, type LegalKey } from './legal-html';

// 약관 공개 페이지(로그인 없이). App Store Connect의 개인정보처리방침 URL과 앱 밖에서 약관을 보여 줄 때 쓴다.
// 앱 안의 약관 보기는 같은 원문을 기기 안에서 그린다(apps/mobile/src/legal)
@Controller('legal')
export class LegalController {
  @Public()
  @Get(':doc')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  page(@Param('doc') doc: string): string {
    if (!LEGAL_KEYS.includes(doc as LegalKey)) throw new NotFoundException('legal_not_found');
    return renderLegalPage(doc as LegalKey);
  }
}
