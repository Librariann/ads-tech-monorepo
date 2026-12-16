import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { NaverAdsApiService } from './client/api.service';
import { NaverAdsCredentialsService } from './auth/credentials.service';
import { NaverAdsController } from './naver-ads.controller';
import { NaverAdsService } from './naver-ads.service';
import { NaverAdsOperation } from '../database/entities/naver-ads-operation.entity';
import { NaverAdsManagementApiService } from './management/api.service';
import { NaverAdsManagementService } from './management/management.service';
import { NaverAdsManagementController } from './management/management.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AdAccount,
      AdPlatformConnection,
      WorkspaceMember,
      NaverAdsOperation,
    ]),
    BillingModule,
    WorkspacesModule,
  ],
  providers: [
    NaverAdsApiService,
    NaverAdsCredentialsService,
    NaverAdsService,
    NaverAdsManagementApiService,
    NaverAdsManagementService,
  ],
  controllers: [NaverAdsController, NaverAdsManagementController],
})
export class NaverAdsModule {}
