import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PqcColumnService } from './pqc-column.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [PqcColumnService],
  exports: [PqcColumnService],
})
export class CryptoModule {}
