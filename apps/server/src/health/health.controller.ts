import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/public.decorator';

// 배포 헬스 체크(Lightsail, buildspec.yml의 healthCheck.path). 운영에서는 API 문서(/api)를 닫으므로 이 경로를 쓴다
@Controller('health')
export class HealthController {
  @Public()
  @Get()
  check() {
    return { status: 'ok' };
  }
}
