import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { MetaAdsConnectionsService } from './accounts/connections.service';
import {
  MetaAdsController,
  MetaAdsOAuthCallbackController,
} from './meta-ads.controller';
import { MetaAdsGraphService } from './client/graph.service';
import { MetaAdsOAuthService } from './auth/oauth.service';
import { MetaAdsReportingService } from './reporting/reporting.service';
import { MetaAdsStateService } from './auth/state.service';
import { MetaAdsTokenService } from './auth/token.service';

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
