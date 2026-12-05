import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class SendCustomMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(4096, { message: 'Message cannot exceed 4096 characters' })
  message?: string;

  @IsOptional()
  @IsString()
  mediaUrl?: string;

  @IsOptional()
  @IsIn(['image', 'document'])
  mediaType?: 'image' | 'document';

  @IsOptional()
  @IsString()
  filename?: string;

  @IsOptional()
  @IsString()
  templateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  clientMessageId?: string;
}
