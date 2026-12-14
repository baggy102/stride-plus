import { Reflector } from '@nestjs/core';
import { HealthController } from './health.controller';
import { IS_PUBLIC_KEY } from '../common/public.decorator';

describe('HealthController', () => {
  it('토큰 없이 열리는 헬스 체크(배포 확인용)', () => {
    const controller = new HealthController();
    expect(controller.check()).toEqual({ status: 'ok' });
    expect(new Reflector().get(IS_PUBLIC_KEY, HealthController.prototype.check)).toBe(true);
  });
});
