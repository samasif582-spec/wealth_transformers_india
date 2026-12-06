import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import { UserRole } from '@prisma/client';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { TemplatesService } from './templates.service';
import { CreateTemplateDto } from './dto/create-template.dto';
import { CreateTemplateVersionDto } from './dto/create-template-version.dto';
import { FilterTemplateDto } from './dto/filter-template.dto';
import { TemplatePreviewDto } from './dto/template-preview.dto';

@Controller('templates')
@UseGuards(JwtAuthGuard, RolesGuard)
export class TemplatesController {
  constructor(private readonly templatesService: TemplatesService) {}

  @Post()
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.CREATED)
  create(
    @Body() dto: CreateTemplateDto,
    @CurrentUser('id') userId?: string,
  ) {
    return this.templatesService.create(dto, userId);
  }

  @Post('preview')
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  preview(@Body() dto: TemplatePreviewDto) {
    return this.templatesService.preview(dto);
  }

  @Post('sync-waba')
  @Roles(UserRole.Admin, UserRole.Super_Admin)
  @HttpCode(HttpStatus.OK)
  syncWaba() {
    return this.templatesService.syncWabaTemplates();
  }

  @Get()
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  findAll(@Query() filters: FilterTemplateDto) {
    return this.templatesService.findAll(filters);
  }

  @Get('counts')
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getCounts() {
    return this.templatesService.getStatusCounts();
  }

  @Get(':id/header-image')
  @Public()
  async getHeaderImage(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const img = await this.templatesService.getHeaderImage(id);
    if (img.redirectUrl) {
      return res.redirect(img.redirectUrl);
    }
    res.setHeader('Content-Type', img.mimeType || 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(img.buffer);
  }

  @Get(':id')
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.findOne(id);
  }

  @Post(':id/versions')
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.CREATED)
  createVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateTemplateVersionDto,
  ) {
    return this.templatesService.createVersion(id, dto);
  }

  @Post(':id/submit')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  submitForApproval(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.submitForApproval(id);
  }

  @Post(':id/approve')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.approve(id);
  }

  @Post(':id/reject')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('reason') reason?: string,
  ) {
    return this.templatesService.reject(id, reason || 'Rejected during supervisory review');
  }

  @Post(':id/sync-quality')
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  syncQuality(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.syncQuality(id);
  }

  @Delete(':id')
  @Roles(UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  archive(@Param('id', ParseUUIDPipe) id: string) {
    return this.templatesService.archive(id);
  }
}
