import { Logger } from '@nestjs/common';
import type { Model, Types } from 'mongoose';
import type { LocationLog, LocationLogDocument } from './location-log.schema';

const logger = new Logger('LocationLog');

export type LocationLogEntry = { userId: Types.ObjectId; runId: Types.ObjectId; event: LocationLog['event']; points?: number };

// 확인자료를 남긴다. 기록이 실패해도 러닝 저장·삭제는 막지 않는다(실패는 서버 로그로 — 좌표·이메일은 남기지 않는다)
export async function writeLocationLogs(model: Model<LocationLogDocument>, entries: LocationLogEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const at = new Date();
  try {
    await model.insertMany(entries.map((entry) => ({ ...entry, at })), { ordered: false });
  } catch (error) {
    logger.warn(`location log write failed (${entries.length}): ${(error as Error).message}`);
  }
}
