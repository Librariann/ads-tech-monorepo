import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { MetaAdsConnectionsService } from './meta-ads-connections.service';
import {
  MetaAdsController,
  MetaAdsOAuthCallbackController,
} from './meta-ads.controller';
import { MetaAdsGraphService } from './meta-ads-graph.service';
import { MetaAdsOAuthService } from './meta-ads-oauth.service';
import { MetaAdsReportingService } from './meta-ads-reporting.service';
import { MetaAdsStateService } from './meta-ads-state.service';
import { MetaAdsTokenService } from './meta-ads-token.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AdAccount,
      AdPlatformConnection,
      WorkspaceMember,
    ]),
    BillingModule,
    WorkspacesModule,
  ],
  controllers: [MetaAdsController, MetaAdsOAuthCallbackController],
  providers: [
    MetaAdsConnectionsService,
    MetaAdsGraphService,
    MetaAdsOAuthService,
    MetaAdsReportingService,
    MetaAdsStateService,
    MetaAdsTokenService,
  ],
})
export class MetaAdsModule {}
