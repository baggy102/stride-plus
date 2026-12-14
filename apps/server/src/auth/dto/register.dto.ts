import { Equals, IsEmail, IsString, MinLength } from 'class-validator';
import { NoBannedWords } from '../../common/banned-words';
import { LEGAL_VERSIONS } from '../legal-versions';
import { NormalizeEmail } from './normalize-email';

export class RegisterDto {
  @IsString()
  @MinLength(2)
  @NoBannedWords()
  username: string;

  @NormalizeEmail()
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  password: string;

  // 필수 동의 3종 — 동의한 약관 버전. 없거나 현재 버전이 아니면 400 consent_required
  @Equals(LEGAL_VERSIONS.terms, { message: 'consent_required' })
  termsVersion: string;

  @Equals(LEGAL_VERSIONS.privacy, { message: 'consent_required' })
  privacyVersion: string;

  @Equals(LEGAL_VERSIONS.location, { message: 'consent_required' })
  locationVersion: string;

  // 만 14세 이상 확인(위치정보법 제25조·개인정보 보호법 제22조의2). 만 14세 미만은 가입을 받지 않는다
  @Equals(true, { message: 'age_confirmation_required' })
  over14: boolean;
}
