import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { NaverAdsApiService } from './naver-ads-api.service';
import { NaverAdsCredentialsService } from './naver-ads-credentials.service';
import { NaverAdsController } from './naver-ads.controller';
import { NaverAdsService } from './naver-ads.service';
import { NaverAdsOperation } from '../database/entities/naver-ads-operation.entity';
import { NaverAdsManagementApiService } from './naver-ads-management-api.service';
import { NaverAdsManagementService } from './naver-ads-management.service';
import { NaverAdsManagementController } from './naver-ads-management.controller';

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
