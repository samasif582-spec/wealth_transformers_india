import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  BadRequestException,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Response } from 'express';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtPayload } from '../auth/auth.service';
import { CampaignsService } from './campaigns.service';
import { CampaignArchiveService } from './campaign-archive.service';
import { CreateCampaignDto } from './dto/create-campaign.dto';
import { QueryCampaignsDto } from './dto/query-campaigns.dto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateArchiveIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 10) {
    throw new BadRequestException('ids must be a non-empty array of at most 10 campaign UUIDs');
  }
  for (const id of ids) {
    if (typeof id !== 'string' || !UUID_REGEX.test(id)) {
      throw new BadRequestException('Each campaign ID must be a valid UUID');
    }
  }
  return ids;
}

@Controller('campaigns')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CampaignsController {
  constructor(
    private readonly campaignsService: CampaignsService,
    private readonly archiveService: CampaignArchiveService,
  ) {}

  @Get()
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  findAll(@Query() query: QueryCampaignsDto) {
    return this.campaignsService.findAll(query);
  }

  @Get('queue/status')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getQueueStatus() {
    return this.campaignsService.getQueueStatus();
  }

  @Post('queue/pause')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  pauseQueue() {
    return this.campaignsService.pauseQueue();
  }

  @Post('queue/resume')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  resumeQueue() {
    return this.campaignsService.resumeQueue();
  }

  @Post('jobs/export')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  startExportJob(@Body('ids') ids: string[]) {
    return this.archiveService.startExportJob(validateArchiveIds(ids));
  }

  @Post('jobs/delete')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  startDeleteJob(@Body('ids') ids: string[]) {
    return this.archiveService.startDeleteJob(validateArchiveIds(ids));
  }

  @Post('jobs/backup-delete')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  startBackupAndDeleteJob(@Body('ids') ids: string[]) {
    return this.archiveService.startBackupAndDeleteJob(validateArchiveIds(ids));
  }

  @Get('jobs/:jobId')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getJobStatus(@Param('jobId', ParseUUIDPipe) jobId: string) {
    return this.archiveService.getJobStatus(jobId);
  }

  @Get('jobs/:jobId/download')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  downloadJobZip(@Param('jobId', ParseUUIDPipe) jobId: string, @Res() res: Response) {
    const { buffer, filename } = this.archiveService.getJobZip(jobId);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buffer);
  }

  @Get(':id')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaignsService.findOne(id);
  }

  @Get(':id/logs')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getLogs(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.campaignsService.getCampaignLogs(id, { page, limit, status, search });
  }

  @Post()
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: CreateCampaignDto, @CurrentUser() actor: JwtPayload) {
    return this.campaignsService.create(dto, actor?.sub);
  }

  @Post(':id/approve')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: JwtPayload) {
    return this.campaignsService.approve(id, actor?.sub);
  }

  @Post(':id/reject')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: string,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.campaignsService.reject(id, reason || 'Rejected by administrator', actor?.sub);
  }

  @Post([':id/send', ':id/dispatch'])
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  dispatch(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: JwtPayload) {
    return this.campaignsService.dispatch(id, actor?.sub);
  }

  @Post(':id/pause')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  pause(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: JwtPayload) {
    return this.campaignsService.pause(id, actor?.sub);
  }

  @Post(':id/resume')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  resume(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: JwtPayload) {
    return this.campaignsService.resume(id, actor?.sub);
  }

  @Post(':id/cancel')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason: string,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.campaignsService.cancel(id, reason, actor?.sub);
  }
}
