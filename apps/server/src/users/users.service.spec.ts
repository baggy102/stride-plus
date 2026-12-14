import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { promises as fs } from 'fs';
import { join } from 'path';
import { UsersService } from './users.service';
import { User } from './users.schema';
import { Run } from '../runs/runs.schema';
import { Post } from '../posts/posts.schema';
import { RefreshToken } from '../auth/auth.schema';
import { LocationLog } from '../runs/location-log.schema';
import { ConfigService } from '@nestjs/config';
import { StorageService } from '../storage/storage.service';

const execOf = (value: unknown = {}) => ({ exec: jest.fn().mockResolvedValue(value) });

const mockUserModel = {
  findOne: jest.fn(),
  find: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  updateMany: jest.fn(),
  updateOne: jest.fn(),
  exists: jest.fn(),
  deleteOne: jest.fn(),
};
const mockRunModel = { find: jest.fn(), deleteMany: jest.fn() };
const mockPostModel = { deleteMany: jest.fn(), updateMany: jest.fn() };
const mockRefreshTokenModel = { deleteMany: jest.fn() };
const mockLocationLogModel = { deleteMany: jest.fn() };

describe('UsersService', () => {
  let service: UsersService;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getModelToken(User.name), useValue: mockUserModel },
        { provide: getModelToken(Run.name), useValue: mockRunModel },
        { provide: getModelToken(Post.name), useValue: mockPostModel },
        { provide: getModelToken(RefreshToken.name), useValue: mockRefreshTokenModel },
        { provide: getModelToken(LocationLog.name), useValue: mockLocationLogModel },
        // S3 설정이 없으면 로컬 uploads 폴더 모드
        StorageService,
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();

    service = module.get(UsersService);
    jest.clearAllMocks();
  });

  it('findByEmail — 이메일로 유저 조회', async () => {
    const user = { _id: 'u1', email: 'a@b.com' };
    mockUserModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(user) });

    const result = await service.findByEmail('a@b.com');
    expect(result).toEqual(user);
    expect(mockUserModel.findOne).toHaveBeenCalledWith({ email: 'a@b.com' });
  });

  it('findByEmail — 없으면 null 반환', async () => {
    mockUserModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(null) });

    const result = await service.findByEmail('notfound@b.com');
    expect(result).toBeNull();
  });

  it('findById — ID로 유저 조회', async () => {
    const user = { _id: 'u1', email: 'a@b.com' };
    mockUserModel.findById.mockReturnValue({ exec: jest.fn().mockResolvedValue(user) });

    const result = await service.findById('u1');
    expect(result).toEqual(user);
  });

  it('create — 유저 생성', async () => {
    const newUser = { _id: 'u2', email: 'c@d.com', passwordHash: 'hash' };
    mockUserModel.create.mockResolvedValue(newUser);

    const consents = { terms: 'v', privacy: 'v', location: 'v', agreedAt: new Date() };
    const result = await service.create('c@d.com', 'hash', 'charlie', consents);
    expect(result).toEqual(newUser);
    expect(mockUserModel.create).toHaveBeenCalledWith({ email: 'c@d.com', passwordHash: 'hash', username: 'charlie', consents });
  });

  describe('block / unblock', () => {
    const ME = '64b7f0c2a1b2c3d4e5f60710';
    const TARGET = '64b7f0c2a1b2c3d4e5f60711';

    it('block — 대상을 $addToSet으로 추가(중복 차단은 멱등)', async () => {
      mockUserModel.exists.mockResolvedValue({ _id: TARGET });
      mockUserModel.updateOne.mockReturnValue(execOf());

      await service.block(ME, TARGET);
      await service.block(ME, TARGET);

      expect(mockUserModel.updateOne).toHaveBeenCalledTimes(2);
      expect(mockUserModel.updateOne).toHaveBeenCalledWith(
        { _id: ME },
        { $addToSet: { blocked: new Types.ObjectId(TARGET) } },
      );
    });

    it('block — 자기 자신이면 400(cannot_block_self)', async () => {
      await expect(service.block(ME, ME)).rejects.toThrow(new BadRequestException('cannot_block_self'));
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('block — 없는 사용자면 404', async () => {
      mockUserModel.exists.mockResolvedValue(null);
      await expect(service.block(ME, TARGET)).rejects.toThrow(new NotFoundException('user_not_found'));
      expect(mockUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('block — 형식이 틀린 ID면 조회 없이 404', async () => {
      await expect(service.block(ME, 'abc')).rejects.toThrow(new NotFoundException('user_not_found'));
      expect(mockUserModel.exists).not.toHaveBeenCalled();
    });

    it('unblock — 대상을 $pull', async () => {
      mockUserModel.updateOne.mockReturnValue(execOf());
      await service.unblock(ME, TARGET);
      expect(mockUserModel.updateOne).toHaveBeenCalledWith(
        { _id: ME },
        { $pull: { blocked: new Types.ObjectId(TARGET) } },
      );
    });

    it('blockedUsers — 차단한 순서대로 닉네임과 함께, 탈퇴한 사용자는 뺀다', async () => {
      const GONE = '64b7f0c2a1b2c3d4e5f60712';
      const THIRD = '64b7f0c2a1b2c3d4e5f60713';
      mockUserModel.findById.mockReturnValue({
        select: () => ({ lean: () => execOf({ blocked: [THIRD, GONE, TARGET].map((id) => new Types.ObjectId(id)) }) }),
      });
      mockUserModel.find.mockReturnValue({
        select: () => ({ lean: () => execOf([
          { _id: new Types.ObjectId(TARGET), username: '러너A' },
          { _id: new Types.ObjectId(THIRD), username: '러너C' },
        ]) }),
      });

      expect(await service.blockedUsers(ME)).toEqual([
        { _id: THIRD, username: '러너C' },
        { _id: TARGET, username: '러너A' },
      ]);
    });

    it('blockedUsers — 차단한 사용자가 없으면 조회 없이 빈 목록', async () => {
      mockUserModel.findById.mockReturnValue({ select: () => ({ lean: () => execOf({ blocked: [] }) }) });
      expect(await service.blockedUsers(ME)).toEqual([]);
      expect(mockUserModel.find).not.toHaveBeenCalled();
    });

    it('isBlocking — 내 blocked에 있으면 true, 형식이 틀리면 false', async () => {
      mockUserModel.exists.mockResolvedValue({ _id: ME });
      expect(await service.isBlocking(ME, TARGET)).toBe(true);
      expect(await service.isBlocking(ME, 'abc')).toBe(false);
    });
  });

  describe('deleteAccount', () => {
    const USER_ID = '64b7f0c2a1b2c3d4e5f60719';
    const oid = new Types.ObjectId(USER_ID);
    const runId = new Types.ObjectId();
    let unlinkSpy: jest.SpyInstance;
    const order: string[] = [];

    beforeEach(() => {
      order.length = 0;
      const track = (name: string, value: unknown = {}) =>
        jest.fn(() => { order.push(name); return execOf(value); });
      mockRunModel.find.mockReturnValue({
        select: () => ({ lean: () => execOf([
          { _id: runId, photoUrls: ['/uploads/a.jpg', '/uploads/../../evil.txt'], routeImageUrl: '/uploads/r.png' },
        ]) }),
      });
      mockPostModel.deleteMany.mockImplementation(track('posts.deleteMany'));
      mockPostModel.updateMany.mockImplementation(track('posts.updateMany'));
      mockRunModel.deleteMany.mockImplementation(track('runs.deleteMany'));
      mockUserModel.updateMany.mockImplementation(track('users.updateMany'));
      mockRefreshTokenModel.deleteMany.mockImplementation(track('tokens.deleteMany'));
      mockLocationLogModel.deleteMany.mockImplementation(track('locationLogs.deleteMany'));
      mockUserModel.deleteOne.mockImplementation(track('users.deleteOne'));
      unlinkSpy = jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);
    });

    afterEach(() => unlinkSpy.mockRestore());

    it('연관 데이터를 각 조건으로 지우고 사용자 문서는 마지막에 지운다', async () => {
      await service.deleteAccount(USER_ID);

      expect(mockPostModel.deleteMany).toHaveBeenCalledWith({ $or: [{ userId: oid }, { runId: { $in: [runId] } }] });
      // 응원(likes)과 응원 기록(cheerLog, N1 집계)을 함께 뺀다
      expect(mockPostModel.updateMany).toHaveBeenCalledWith(
        { $or: [{ likes: oid }, { 'cheerLog.userId': oid }] },
        { $pull: { likes: oid, cheerLog: { userId: oid } } },
      );
      expect(mockRunModel.deleteMany).toHaveBeenCalledWith({ userId: oid });
      expect(mockUserModel.updateMany).toHaveBeenCalledWith(
        { $or: [{ following: oid }, { blocked: oid }] },
        { $pull: { following: oid, blocked: oid } },
      );
      expect(mockRefreshTokenModel.deleteMany).toHaveBeenCalledWith({ userId: oid });
      expect(mockUserModel.deleteOne).toHaveBeenCalledWith({ _id: oid });
      expect(order[order.length - 1]).toBe('users.deleteOne');
      // 동의 전부 철회 — 위치정보 확인자료도 함께 파기(위치정보법 제24조④)
      expect(mockLocationLogModel.deleteMany).toHaveBeenCalledWith({ userId: oid });
    });

    it('업로드 파일은 파일명만으로 uploads 폴더 안에서 지운다', async () => {
      await service.deleteAccount(USER_ID);

      const uploads = join(process.cwd(), 'uploads');
      expect(unlinkSpy).toHaveBeenCalledWith(join(uploads, 'a.jpg'));
      expect(unlinkSpy).toHaveBeenCalledWith(join(uploads, 'r.png'));
      expect(unlinkSpy).toHaveBeenCalledWith(join(uploads, 'evil.txt'));
      for (const [path] of unlinkSpy.mock.calls) expect(String(path).startsWith(uploads)).toBe(true);
    });

    it('파일 삭제가 실패해도 예외 없이 끝난다', async () => {
      unlinkSpy.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      await expect(service.deleteAccount(USER_ID)).resolves.toBeUndefined();
    });
  });
});
