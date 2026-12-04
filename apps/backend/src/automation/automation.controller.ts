import { Body, Controller, Get, Patch, Post, Param, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AutomationService } from './automation.service';
import { N8nLifecycleService } from './n8n-lifecycle.service';

@Controller('automation')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AutomationController {
  constructor(
    private readonly automationService: AutomationService,
    private readonly n8nLifecycle: N8nLifecycleService,
  ) {}

  @Get('workflows')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  listWorkflows() {
    return this.automationService.listWorkflows();
  }

  @Post('workflows/:id/trigger')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  triggerWorkflow(@Param('id') id: string) {
    return this.automationService.triggerWorkflow(id);
  }

  @Get('birthdays/today')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getTodayBirthdays() {
    return this.n8nLifecycle.getTodayBirthdays();
  }

  @Post('birthdays/send')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  sendTodayBirthdays(
    @Body() body: { clientIds?: string[]; templateId?: string; force?: boolean },
  ) {
    return this.n8nLifecycle.sendTodayBirthdays(body || {});
  }

  @Post('n8n/wake')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  wakeN8n() {
    return this.n8nLifecycle.wakeN8n();
  }

  @Post('n8n/sleep')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  sleepN8n() {
    return this.n8nLifecycle.sleepN8n();
  }

  @Post('n8n/run-cycle')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  runDailyCycle(@Body('force') force?: boolean) {
    return this.n8nLifecycle.runDailyBirthdayCycle(Boolean(force));
  }

  @Patch('n8n/schedule')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  updateSchedule(
    @Body()
    body: {
      scheduleTimeIst?: string;
      autoSleepAfterRun?: boolean;
      enabled?: boolean;
    },
  ) {
    return this.n8nLifecycle.updateSchedule(body || {});
  }
}
