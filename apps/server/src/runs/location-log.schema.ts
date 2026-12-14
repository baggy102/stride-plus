import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema, Types } from 'mongoose';

export type LocationLogDocument = LocationLog & Document;

// 위치정보 수집·이용·제공사실 확인자료(위치정보법 제16조②). 러닝(개인위치정보)을 저장·삭제한 사실을 자동으로 남긴다.
// - 러닝 하나를 지우면 경로는 파기하고 이 기록은 남긴다(제23조①: 확인자료는 파기 대상에서 뺀다)
// - 계정을 지우면(동의 전부 철회) 이 기록도 함께 파기한다(제24조④ — UsersService.deleteAccount)
// - 보관 기간이 지나면 TTL 색인이 지운다. 기간은 docs/legal/location-terms.md(제8조)와 같아야 한다
// 경로 좌표는 남기지 않는다(점 개수만)
export const LOCATION_LOG_RETENTION_DAYS = 365;
export const LOCATION_LOG_EVENTS = ['collect', 'delete'] as const;

@Schema({ collection: 'location_logs', versionKey: false })
export class LocationLog {
  @Prop({ required: true, type: MongooseSchema.Types.ObjectId })
  userId: Types.ObjectId;

  @Prop({ required: true, type: MongooseSchema.Types.ObjectId })
  runId: Types.ObjectId;

  @Prop({ required: true, type: String, enum: LOCATION_LOG_EVENTS })
  event: (typeof LOCATION_LOG_EVENTS)[number];

  // 수집한 경로 점 개수(collect만). 좌표 자체는 기록하지 않는다
  @Prop()
  points?: number;

  @Prop({ required: true, default: () => new Date() })
  at: Date;
}

export const LocationLogSchema = SchemaFactory.createForClass(LocationLog);
LocationLogSchema.index({ at: 1 }, { expireAfterSeconds: LOCATION_LOG_RETENTION_DAYS * 24 * 60 * 60 });
LocationLogSchema.index({ userId: 1, at: -1 });
