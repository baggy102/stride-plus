import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { mongo } from 'mongoose';
import { AuthService } from './auth.service';
import { RefreshToken } from './auth.schema';
import { UsersService } from '../users/users.service';
import { LEGAL_VERSIONS } from './legal-versions';

const mockRefreshTokenModel = { findOne: jest.fn(), create: jest.fn(), deleteOne: jest.fn() };
const mockUsersService = { findByEmail: jest.fn(), findById: jest.fn(), create: jest.fn() };
const mockJwtService = { sign: jest.fn().mockReturnValue('mocked-token'), verify: jest.fn() };
const mockConfigService = { get: jest.fn().mockReturnValue('secret') };

describe('AuthService', () => {
  let service: AuthService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: getModelToken(RefreshToken.name), useValue: mockRefreshTokenModel },
        { provide: UsersService, useValue: mockUsersService },
        { provide: JwtService, useValue: mockJwtService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();
    service = module.get(AuthService);
    jest.clearAllMocks();
    mockJwtService.sign.mockReturnValue('mocked-token');
    mockConfigService.get.mockReturnValue('secret');
  });

  describe('register', () => {
    it('새 유저를 생성하고 토큰+유저 반환', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);
      mockUsersService.create.mockResolvedValue({ _id: 'u1', email: 'a@b.com', username: 'alice' });
      mockRefreshTokenModel.create.mockResolvedValue({});

      const result = await service.register('alice', 'a@b.com', 'password123');

      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
      expect(result.user.email).toBe('a@b.com');
      // 동의 버전은 지금 시행 중인 약관 버전(LEGAL_VERSIONS) — 약관을 고쳐 버전을 올려도 이 테스트는 그대로
      expect(mockUsersService.create).toHaveBeenCalledWith('a@b.com', expect.any(String), 'alice', {
        ...LEGAL_VERSIONS,
        over14: true,
        agreedAt: expect.any(Date),
      });
    });

    it('이미 존재하는 이메일이면 ConflictException', async () => {
      mockUsersService.findByEmail.mockResolvedValue({ _id: 'u1' });
      await expect(service.register('alice', 'a@b.com', 'pw')).rejects.toThrow(ConflictException);
    });

    it('동시 가입으로 유니크 인덱스에 걸리면(E11000) 500이 아니라 ConflictException', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);
      mockUsersService.create.mockRejectedValue(new mongo.MongoServerError({ message: 'E11000 duplicate key', code: 11000 }));
      await expect(service.register('alice', 'a@b.com', 'pw')).rejects.toThrow(ConflictException);
    });

    it('비밀번호를 해싱해서 저장', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);
      mockUsersService.create.mockResolvedValue({ _id: 'u1', email: 'a@b.com', username: 'alice' });
      mockRefreshTokenModel.create.mockResolvedValue({});

      await service.register('alice', 'a@b.com', 'plaintext');

      const hashedPw = mockUsersService.create.mock.calls[0][1];
      expect(await bcrypt.compare('plaintext', hashedPw)).toBe(true);
    });
  });

  describe('login', () => {
    it('유효한 인증 정보로 토큰+유저 발급', async () => {
      const user = { _id: { toString: () => 'u1' }, email: 'a@b.com', username: 'alice', passwordHash: await bcrypt.hash('pw', 10) };
      mockUsersService.findByEmail.mockResolvedValue(user);
      mockRefreshTokenModel.create.mockResolvedValue({});

      const result = await service.login('a@b.com', 'pw');
      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('user');
    });

    it('이메일 없으면 UnauthorizedException', async () => {
      mockUsersService.findByEmail.mockResolvedValue(null);
      await expect(service.login('x@b.com', 'pw')).rejects.toThrow(UnauthorizedException);
    });

    it('비밀번호 틀리면 UnauthorizedException', async () => {
      const user = { _id: { toString: () => 'u1' }, email: 'a@b.com', passwordHash: await bcrypt.hash('correct', 10) };
      mockUsersService.findByEmail.mockResolvedValue(user);
      await expect(service.login('a@b.com', 'wrong')).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('refresh', () => {
    it('유효한 리프레시 토큰으로 새 토큰 발급', async () => {
      mockJwtService.verify.mockReturnValue({ sub: 'u1' });
      const storedToken = { expiresAt: new Date(Date.now() + 60000), deleteOne: jest.fn().mockResolvedValue({}) };
      mockRefreshTokenModel.findOne.mockResolvedValue(storedToken);
      mockUsersService.findById.mockResolvedValue({ _id: 'u1', email: 'a@b.com' });
      mockRefreshTokenModel.create.mockResolvedValue({});

      const result = await service.refresh('valid-token');
      expect(result).toHaveProperty('accessToken');
      expect(result).toHaveProperty('refreshToken');
      expect(storedToken.deleteOne).toHaveBeenCalled();
    });

    it('갱신 응답에 GET /users/me와 같은 모양의 user를 함께 돌려준다(내부 필드는 빼고)', async () => {
      mockJwtService.verify.mockReturnValue({ sub: 'u1' });
      mockRefreshTokenModel.findOne.mockResolvedValue({ expiresAt: new Date(Date.now() + 60000), deleteOne: jest.fn().mockResolvedValue({}) });
      mockUsersService.findById.mockResolvedValue({
        _id: 'u1',
        email: 'a@b.com',
        username: 'alice',
        profileImageUrl: 'https://cdn/a.png',
        passwordHash: 'hash',
        blocked: [],
        consents: { terms: '2026-11-01' },
      });
      mockRefreshTokenModel.create.mockResolvedValue({});

      const result = await service.refresh('valid-token');
      // 예전 앱이 읽는 필드는 그대로
      expect(result.accessToken).toBe('mocked-token');
      expect(result.refreshToken).toBe('mocked-token');
      expect(result.user).toEqual({ _id: 'u1', email: 'a@b.com', username: 'alice', profileImageUrl: 'https://cdn/a.png' });
    });

    it('사용자가 지워졌으면 토큰을 돌려주지 않고 UnauthorizedException', async () => {
      mockJwtService.verify.mockReturnValue({ sub: 'u1' });
      const storedToken = { expiresAt: new Date(Date.now() + 60000), deleteOne: jest.fn() };
      mockRefreshTokenModel.findOne.mockResolvedValue(storedToken);
      mockUsersService.findById.mockResolvedValue(null);
      await expect(service.refresh('valid-token')).rejects.toThrow(UnauthorizedException);
      expect(mockRefreshTokenModel.create).not.toHaveBeenCalled();
    });

    it('만료된 토큰이면 UnauthorizedException', async () => {
      mockJwtService.verify.mockReturnValue({ sub: 'u1' });
      mockRefreshTokenModel.findOne.mockResolvedValue({ expiresAt: new Date(Date.now() - 1000), deleteOne: jest.fn() });
      await expect(service.refresh('expired')).rejects.toThrow(UnauthorizedException);
    });

    it('저장된 토큰 없으면 UnauthorizedException', async () => {
      mockJwtService.verify.mockReturnValue({ sub: 'u1' });
      mockRefreshTokenModel.findOne.mockResolvedValue(null);
      await expect(service.refresh('no-token')).rejects.toThrow(UnauthorizedException);
    });

    it('JWT verify 실패 시 UnauthorizedException', async () => {
      mockJwtService.verify.mockImplementation(() => { throw new Error('invalid'); });
      await expect(service.refresh('bad')).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('logout', () => {
    it('해당 refresh 토큰만 삭제', async () => {
      mockRefreshTokenModel.deleteOne.mockResolvedValue({ deletedCount: 1 });
      await service.logout('rt-1');
      expect(mockRefreshTokenModel.deleteOne).toHaveBeenCalledWith({ token: 'rt-1' });
    });

    it('없는 토큰이어도 예외 없이 끝남 (멱등)', async () => {
      mockRefreshTokenModel.deleteOne.mockResolvedValue({ deletedCount: 0 });
      await expect(service.logout('unknown')).resolves.toBeUndefined();
    });

    it('로그아웃한 토큰으로 갱신하면 UnauthorizedException', async () => {
      mockRefreshTokenModel.deleteOne.mockResolvedValue({ deletedCount: 1 });
      await service.logout('rt-1');

      mockJwtService.verify.mockReturnValue({ sub: 'u1' });
      mockRefreshTokenModel.findOne.mockResolvedValue(null);
      await expect(service.refresh('rt-1')).rejects.toThrow(UnauthorizedException);
    });
  });
});
