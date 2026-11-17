import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import { GoogleAdsAccountCreation } from '../database/entities/google-ads-account-creation.entity';
import { GoogleAdsAccountCreationService } from './google-ads-account-creation.service';
import { GoogleAdsAccountProviderService } from './google-ads-account-provider.service';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { GoogleAdsApiService } from './google-ads-api.service';
import { GoogleAdsConnectionsService } from './google-ads-connections.service';
import {
  GoogleAdsController,
  GoogleAdsOAuthCallbackController,
} from './google-ads.controller';
import { GoogleAdsHttpService } from './google-ads-http.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';
import { GoogleAdsOnboardingService } from './google-ads-onboarding.service';
import { GoogleAdsStateService } from './google-ads-state.service';
import { TokenEncryptionService } from './token-encryption.service';
import { GoogleAdsReportingController } from './google-ads-reporting.controller';
import { GoogleAdsReportingService } from './google-ads-reporting.service';
import { GoogleAdsCampaignCreation } from '../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsCampaignsController } from './google-ads-campaigns.controller';
import { GoogleAdsCampaignCreationService } from './google-ads-campaign-creation.service';
import { GoogleAdsCampaignProviderService } from './google-ads-campaign-provider.service';
import { GoogleAdsCampaignUpdate } from '../database/entities/google-ads-campaign-update.entity';
import { GoogleAdsManagedAd } from '../database/entities/google-ads-managed-ad.entity';
import { GoogleAdsCampaignManagementService } from './google-ads-campaign-management.service';
import { GoogleAdsCampaignEditProviderService } from './google-ads-campaign-edit-provider.service';
import { GoogleAdsCampaignManagementController } from './google-ads-campaign-management.controller';
import { GoogleAdsCampaignDiscoveryService } from './google-ads-campaign-discovery.service';
import { GoogleAdsAdGroupCreation } from '../database/entities/google-ads-ad-group-creation.entity';
import { GoogleAdsAdGroupCreationService } from './google-ads-ad-group-creation.service';
import { GoogleAdsAdGroupProviderService } from './google-ads-ad-group-provider.service';
import { GoogleAdsAdGroupsController } from './google-ads-ad-groups.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AdAccount,
      AdPlatformConnection,
      WorkspaceMember,
      GoogleAdsAccountCreation,
      GoogleAdsCampaignCreation,
      GoogleAdsCampaignUpdate,
      GoogleAdsManagedAd,
      GoogleAdsAdGroupCreation,
    ]),
    BillingModule,
    WorkspacesModule,
  ],
  controllers: [
    GoogleAdsController,
    GoogleAdsOAuthCallbackController,
    GoogleAdsReportingController,
    GoogleAdsCampaignsController,
    GoogleAdsCampaignManagementController,
    GoogleAdsAdGroupsController,
  ],
  providers: [
    GoogleAdsReportingService,
    GoogleAdsCampaignCreationService,
    GoogleAdsCampaignProviderService,
    GoogleAdsCampaignManagementService,
    GoogleAdsCampaignDiscoveryService,
    GoogleAdsAdGroupCreationService,
    GoogleAdsAdGroupProviderService,
    GoogleAdsCampaignEditProviderService,
    GoogleAdsAccountCreationService,
    GoogleAdsAccountProviderService,
    GoogleAdsApiService,
    GoogleAdsConnectionsService,
    GoogleAdsHttpService,
    GoogleAdsOAuthService,
    GoogleAdsOnboardingService,
    GoogleAdsStateService,
    TokenEncryptionService,
  ],
})
export class GoogleAdsModule {}
