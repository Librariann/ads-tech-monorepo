import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { RedisModule } from './redis/redis.module';
import { databaseEntities } from './database/entities';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { BillingModule } from './billing/billing.module';
import { GoogleAdsModule } from './google-ads/google-ads.module';
import { AdminModule } from './admin/admin.module';
import { MetaAdsModule } from './meta-ads/meta-ads.module';
import { NaverAdsModule } from './naver-ads/naver-ads.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [`.env.${process.env.NODE_ENV || 'dev'}`, '.env'],
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get<string>('DB_HOST', 'localhost'),
        port: parseInt(configService.get<string>('DB_PORT', '5432'), 10),
        username: configService.get<string>('DB_USERNAME', 'postgres'),
        password: configService.get<string>('DB_PASSWORD', 'postgres'),
        database: configService.get<string>('DB_DATABASE', 'ads_tech'),
        entities: databaseEntities,
        synchronize: true,
      }),
    }),
    RedisModule,
    BillingModule,
    UsersModule,
    AuthModule,
    WorkspacesModule,
    GoogleAdsModule,
    MetaAdsModule,
    NaverAdsModule,
    AdminModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
