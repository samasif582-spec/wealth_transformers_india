import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { HybridJwtService } from './hybrid-jwt.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RolesGuard } from './guards/roles.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { RedisModule } from '../redis/redis.module';

@Module({
  imports: [
    PrismaModule,
    RedisModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const pubKeyRaw = config.get<string>('JWT_PUBLIC_KEY', '');
        const privKeyRaw = config.get<string>('JWT_PRIVATE_KEY', '');
        if (!pubKeyRaw || !privKeyRaw) {
          throw new Error('JWT_PUBLIC_KEY and JWT_PRIVATE_KEY environment variables are required (fail-closed)');
        }
        return {
          publicKey: Buffer.from(pubKeyRaw, 'base64').toString('utf-8'),
          privateKey: Buffer.from(privKeyRaw, 'base64').toString('utf-8'),
          signOptions: {
            algorithm: 'RS256',
            keyid: config.get<string>('JWT_KEY_ID', 'wt-rs256-v2'),
            expiresIn: Number(config.get<number>('JWT_ACCESS_TOKEN_TTL', 900)),
          },
          verifyOptions: {
            algorithms: ['RS256'],
          },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, HybridJwtService, JwtStrategy, JwtAuthGuard, RolesGuard],
  exports: [AuthService, HybridJwtService, JwtModule, JwtAuthGuard, RolesGuard],
})
export class AuthModule {}
