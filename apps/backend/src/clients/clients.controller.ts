import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  BadRequestException,
  Res,
  Req,
  Sse,
} from '@nestjs/common';
import { Response, Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { diskStorage } = require('multer');
import * as fs from 'fs';
import * as path from 'path';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ClientsService } from './clients.service';
import { ChatStorageService } from './chat-storage.service';
import { ChatEventsService } from './chat-events.service';
import { CreateClientDto } from './dto/create-client.dto';
import { UpdateClientDto } from './dto/update-client.dto';
import { QueryClientsDto } from './dto/query-clients.dto';
import { ErasureRequestDto } from './dto/erasure-request.dto';
import { SendCustomMessageDto } from './dto/send-custom-message.dto';
import { JwtPayload } from '../auth/auth.service';

@Controller('clients')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ClientsController {
  constructor(
    private readonly clientsService: ClientsService,
    private readonly chatStorage: ChatStorageService,
    private readonly chatEvents: ChatEventsService,
  ) {}

  @Sse('events')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  streamChatEvents(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    return this.chatEvents.stream();
  }

  @Get()
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  findAll(@Query() query: QueryClientsDto) {
    return this.clientsService.findAll(query);
  }

  @Get('stats')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getStats() {
    return this.clientsService.getStats();
  }

  @Post()
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.CREATED)
  create(@Body() dto: CreateClientDto, @CurrentUser() actor: JwtPayload) {
    return this.clientsService.create(dto, actor?.sub);
  }

  @Post('import')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @UseInterceptors(FileInterceptor('file'))
  @HttpCode(HttpStatus.OK)
  importClients(
    @UploadedFile() file: { buffer?: Buffer; path?: string; originalname?: string },
    @CurrentUser() actor: JwtPayload,
  ) {
    if (!file) {
      throw new BadRequestException('Import file is required');
    }
    return this.clientsService.import(file, actor?.sub);
  }

  @Get('export')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  exportClients(@Query() query: QueryClientsDto) {
    return this.clientsService.export(query);
  }

  @Get('chats')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getChatList(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('q') q?: string,
    @Query('filter') filter?: 'ALL' | 'OPTED_IN' | 'HNI' | 'RETAIL' | 'CORPORATE' | 'PROSPECT',
  ) {
    return this.clientsService.getChatList({
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 40,
      q,
      filter,
    });
  }

  @Get(':id')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.clientsService.findOne(id);
  }

  @Patch(':id')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateClientDto,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.clientsService.update(id, dto, actor?.sub);
  }

  @Delete(':id')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  softDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.clientsService.softDelete(id, actor?.sub);
  }

  @Post(':id/restore')
  @Roles(UserRole.Super_Admin)
  @HttpCode(HttpStatus.OK)
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.clientsService.restore(id, actor?.sub);
  }

  @Post(':id/erasure')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  eraseClient(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ErasureRequestDto,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.clientsService.eraseClient(id, dto, actor?.sub);
  }

  // Alias for compatibility
  @Post(':id/erase')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  eraseAlias(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: JwtPayload,
    @Body() dto?: ErasureRequestDto,
  ) {
    const erasureDto: ErasureRequestDto = dto && dto.confirmed !== undefined
      ? dto
      : { confirmed: true, reason: 'Right-to-erasure requested' };
    return this.clientsService.eraseClient(id, erasureDto, actor?.sub);
  }

  @Get(':id/messages')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  getClientMessages(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('limit') limit?: string,
    @Query('before') before?: string,
  ) {
    return this.clientsService.getClientMessages(
      id,
      limit ? parseInt(limit, 10) : 50,
      before,
    );
  }

  @Post(':id/message')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  sendCustomMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendCustomMessageDto,
    @CurrentUser() actor: JwtPayload,
  ) {
    return this.clientsService.sendCustomMessage(
      id,
      dto,
      actor?.sub,
      actor?.role as UserRole,
    );
  }

  @Post(':id/template')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  sendApprovedTemplate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('templateId', ParseUUIDPipe) templateId: string,
  ) {
    return this.clientsService.sendApprovedTemplate(id, templateId);
  }

  @Post('bulk-delete')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @HttpCode(HttpStatus.OK)
  bulkDelete(@Body() body: { ids: string[] }) {
    return this.clientsService.bulkDelete(body?.ids || []);
  }

  @Post('chat-media')
  @Roles(UserRole.Super_Admin, UserRole.Admin)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 16 * 1024 * 1024 },
      storage: diskStorage({
        destination: (_req: any, _file: any, cb: (err: Error | null, dest: string) => void) => {
          const mediaDir = path.join(
            process.env.CHAT_STORAGE_DIR || path.resolve(process.cwd(), 'data', 'chats'),
            'media',
          );
          fs.mkdirSync(mediaDir, { recursive: true });
          cb(null, mediaDir);
        },
        filename: (_req: any, file: { originalname: string }, cb: (err: Error | null, name: string) => void) => {
          const safe = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          cb(null, safe);
        },
      }),
    }),
  )
  @HttpCode(HttpStatus.OK)
  async uploadChatMedia(
    @UploadedFile() file: { originalname: string; filename: string; mimetype: string },
    @Req() req: Request,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded');
    }
    const isImage = file.mimetype.startsWith('image/');
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host');
    const url = `${proto}://${host}/api/v1/clients/chat-media/${encodeURIComponent(file.filename)}`;
    return {
      url,
      mediaType: isImage ? 'image' : 'document',
      filename: file.originalname,
    };
  }

  @Get('chat-media/:filename')
  @Public()
  serveChatMedia(@Param('filename') filename: string, @Res() res: Response) {
    const safeName = path.basename(filename);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(safeName, {
      root: this.chatStorage.getMediaDir(),
      maxAge: '365d',
      immutable: true,
    });
  }
}
