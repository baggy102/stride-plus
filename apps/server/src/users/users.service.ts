import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, isValidObjectId } from 'mongoose';
import { User, UserDocument } from './users.schema';
import { Run, RunDocument } from '../runs/runs.schema';
import { Post, PostDocument } from '../posts/posts.schema';
import { RefreshToken, RefreshTokenDocument } from '../auth/auth.schema';
import type { Consents } from '../auth/legal-versions';
import { StorageService } from '../storage/storage.service';
import { LocationLog, LocationLogDocument } from '../runs/location-log.schema';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Run.name)
    private readonly runModel: Model<RunDocument>,
    @InjectModel(Post.name)
    private readonly postModel: Model<PostDocument>,
    @InjectModel(RefreshToken.name)
    private readonly refreshTokenModel: Model<RefreshTokenDocument>,
    @InjectModel(LocationLog.name)
    private readonly locationLogModel: Model<LocationLogDocument>,
    private readonly storage: StorageService,
  ) {}

  findByEmail(email: string): Promise<UserDocument | null> {
    return this.userModel.findOne({ email }).exec();
  }

  findById(id: string): Promise<UserDocument | null> {
    return this.userModel.findById(id).exec();
  }

  create(email: string, passwordHash: string, username: string, consents: Consents): Promise<UserDocument> {
    return this.userModel.create({ email, passwordHash, username, consents });
  }

  // 차단은 멱등($addToSet). 형식이 틀리거나 없는 사용자는 404 — 앱은 「없는 사용자」 한 가지로 처리한다.
  async block(userId: string, targetId: string): Promise<void> {
    if (userId === targetId) throw new BadRequestException('cannot_block_self');
    if (!isValidObjectId(targetId) || !(await this.userModel.exists({ _id: targetId }))) {
      throw new NotFoundException('user_not_found');
    }
    await this.userModel
      .updateOne({ _id: userId }, { $addToSet: { blocked: new Types.ObjectId(targetId) } })
      .exec();
  }

  async unblock(userId: string, targetId: string): Promise<void> {
    if (!isValidObjectId(targetId)) throw new NotFoundException('user_not_found');
    await this.userModel
      .updateOne({ _id: userId }, { $pull: { blocked: new Types.ObjectId(targetId) } })
      .exec();
  }

  // 내가 차단한 사용자 목록(설정 → 차단한 사용자, C10). 차단한 순서대로, 그사이 탈퇴한 사용자는 빠진다
  async blockedUsers(userId: string): Promise<{ _id: string; username: string }[]> {
    const me = await this.userModel.findById(userId).select('blocked').lean().exec();
    const ids = (me?.blocked as Types.ObjectId[] | undefined) ?? [];
    if (ids.length === 0) return [];
    const users = await this.userModel.find({ _id: { $in: ids } }).select('_id username').lean().exec();
    const byId = new Map(users.map((user) => [String(user._id), user.username ?? '']));
    return ids
      .map(String)
      .filter((id) => byId.has(id))
      .map((id) => ({ _id: id, username: byId.get(id) ?? '' }));
  }

  async isBlocking(userId: string, targetId: string): Promise<boolean> {
    if (!isValidObjectId(targetId)) return false;
    return !!(await this.userModel.exists({ _id: userId, blocked: new Types.ObjectId(targetId) }));
  }

  // 트랜잭션 없이 순서로 안전하게 지운다: 사용자 문서를 맨 마지막에 지우므로
  // 중간에 실패해도 계정이 남아 있고, 다시 호출하면 이어서 지워진다(각 단계 멱등).
  async deleteAccount(userId: string): Promise<void> {
    const oid = new Types.ObjectId(userId);

    const runs = await this.runModel
      .find({ userId: oid })
      .select('_id photoUrls routeImageUrl')
      .lean()
      .exec();
    const runIds = runs.map((run) => run._id);

    await this.postModel.deleteMany({ $or: [{ userId: oid }, { runId: { $in: runIds } }] }).exec();
    // 남의 러닝에 남긴 응원과 응원 기록(누가 언제)을 함께 뺀다
    await this.postModel
      .updateMany({ $or: [{ likes: oid }, { 'cheerLog.userId': oid }] }, { $pull: { likes: oid, cheerLog: { userId: oid } } })
      .exec();
    await this.runModel.deleteMany({ userId: oid }).exec();
    // 계정 삭제는 위치정보 동의의 전부 철회다 — 개인위치정보와 함께 확인자료도 지체 없이 파기한다(위치정보법 제24조④)
    await this.locationLogModel.deleteMany({ userId: oid }).exec();
    await this.userModel
      .updateMany({ $or: [{ following: oid }, { blocked: oid }] }, { $pull: { following: oid, blocked: oid } })
      .exec();
    await this.refreshTokenModel.deleteMany({ userId: oid }).exec();
    await this.userModel.deleteOne({ _id: oid }).exec();

    const uploadUrls = runs.flatMap((run) => [
      ...((run.photoUrls as string[] | undefined) ?? []),
      (run as unknown as { routeImageUrl?: string }).routeImageUrl ?? '',
    ]);
    await this.storage.remove(uploadUrls);
  }
}
