import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtPayload } from '../auth/auth.service';
import { SettingsService } from '../settings/settings.service';
import {
  AUTO_REPLY_SETTING_KEY,
  AutoReplyConfig,
  normalizeAutoReplyConfig,
} from './auto-reply.config';
import { LlmReplyService } from './llm-reply.service';

@Controller('auto-replies')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AutoReplyController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly llmReplyService: LlmReplyService,
  ) {}

  @Get('config')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getConfig(): AutoReplyConfig & { version: number } {
    return {
      ...this.llmReplyService.getActiveConfig(),
      version: this.settingsService.getVersion(AUTO_REPLY_SETTING_KEY),
    };
  }

  @Put('config')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  async updateConfig(
    @Body() body: Partial<AutoReplyConfig> & { version?: number },
    @CurrentUser() user: JwtPayload,
  ): Promise<AutoReplyConfig & { version: number }> {
    const expectedVersion =
      typeof body?.version === 'number' && Number.isInteger(body.version)
        ? body.version
        : undefined;
    const normalized = normalizeAutoReplyConfig(body);
    const updated = await this.settingsService.update(
      AUTO_REPLY_SETTING_KEY,
      normalized,
      user.sub,
      expectedVersion,
    );
    return {
      ...normalized,
      version: updated.version,
    };
  }

  @Post('test')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  simulate(
    @Body() body: { message?: string; turnCount?: number },
  ) {
    return this.llmReplyService.simulateQuery(
      typeof body?.message === 'string' ? body.message : '',
      typeof body?.turnCount === 'number' ? body.turnCount : 1,
    );
  }
}
