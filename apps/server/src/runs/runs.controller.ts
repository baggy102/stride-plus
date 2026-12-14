import {
  BadRequestException, Controller, Delete, Get, HttpCode, Post, Param, Query, Req,
  UseInterceptors, UploadedFiles, Body,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { RunsService } from './runs.service';
import { StorageService } from '../storage/storage.service';
import { FindRunsDto } from './dto/find-runs.dto';
import { FindDensityDto } from './dto/find-density.dto';
import { FindNewCellsDto } from './dto/find-new-cells.dto';
import { CreateRunDto } from './dto/create-run.dto';

// 메모리로 받아 StorageService가 S3(운영) 또는 uploads 폴더(로컬)에 쓴다. 사진 한 장 10MB까지
const upload = { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } };

@Controller('runs')
export class RunsController {
  constructor(
    private readonly runsService: RunsService,
    private readonly storage: StorageService,
  ) {}

  @Get()
  findRuns(@Req() req: { user: { sub: string } }, @Query() dto: FindRunsDto) {
    if (dto.userId) {
      const from = dto.from ? new Date(dto.from) : undefined;
      const to = dto.to ? new Date(dto.to) : undefined;
      // IsISO8601이 통과시키는 주차 표기(2026-W01) 등은 Date로 못 바꾼다 → 500 대신 400
      if ((from && isNaN(from.getTime())) || (to && isNaN(to.getTime()))) throw new BadRequestException('invalid_period');
      if (from && to && from >= to) throw new BadRequestException('invalid_period');
      return this.runsService.findByUser(req.user.sub, dto.userId, dto.page, dto.limit, from, to);
    }
    return this.runsService.findNearby(req.user.sub, dto.lat ?? 0, dto.lng ?? 0, dto.radius ?? 5000);
  }

  // ':id'보다 먼저 선언해야 'density'가 러닝 ID로 잡히지 않는다
  @Get('density')
  density(@Req() req: { user: { sub: string } }, @Query() dto: FindDensityDto) {
    return this.runsService.density(req.user.sub, dto.lat, dto.lng, dto.radius, dto.cell);
  }

  // 지도 피드 NEW(이번 주 새 길). ':id'보다 먼저 선언한다
  @Get('new-cells')
  newCells(@Req() req: { user: { sub: string } }, @Query() dto: FindNewCellsDto) {
    return this.runsService.newCells(req.user.sub, dto.lat, dto.lng, dto.radius);
  }

  // ':id'보다 먼저 선언해야 'stats'가 러닝 ID로 잡히지 않는다
  @Get('stats/:userId')
  stats(@Req() req: { user: { sub: string } }, @Param('userId') userId: string) {
    return this.runsService.statsByUser(req.user.sub, userId);
  }

  @Get(':id')
  findById(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    return this.runsService.findById(req.user.sub, id);
  }

  // 내 러닝 하나 지우기(C7). 러닝·포스트(응원)를 지운 뒤 사진·경로 이미지를 지운다(파일 삭제 실패는 무시)
  @Delete(':id')
  @HttpCode(204)
  async remove(@Req() req: { user: { sub: string } }, @Param('id') id: string): Promise<void> {
    const uploadUrls = await this.runsService.remove(req.user.sub, id);
    await this.storage.remove(uploadUrls);
  }

  @Post()
  @UseInterceptors(
    FileFieldsInterceptor(
      [{ name: 'routeImage', maxCount: 1 }, { name: 'photos', maxCount: 3 }],
      upload,
    ),
  )
  async create(
    @Req() req: { user: { sub: string } },
    @Body() dto: CreateRunDto,
    @UploadedFiles() files: { routeImage?: Express.Multer.File[]; photos?: Express.Multer.File[] },
  ) {
    const routeImageUrl = files?.routeImage?.[0] ? await this.storage.save(files.routeImage[0]) : '';
    const photoUrls = await Promise.all((files?.photos ?? []).map((f) => this.storage.save(f)));
    return this.runsService.create(req.user.sub, dto, routeImageUrl, photoUrls);
  }
}
