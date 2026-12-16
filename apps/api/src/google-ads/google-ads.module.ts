import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import { GoogleAdsAccountCreation } from '../database/entities/google-ads-account-creation.entity';
import { GoogleAdsAdGroupCreation } from '../database/entities/google-ads-ad-group-creation.entity';
import { GoogleAdsCampaignCreation } from '../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsCampaignUpdate } from '../database/entities/google-ads-campaign-update.entity';
import { GoogleAdsManagedAd } from '../database/entities/google-ads-managed-ad.entity';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { GoogleAdsAccountsController } from './accounts/accounts.controller';
import { GoogleAdsConnectionsService } from './accounts/connections.service';
import { GoogleAdsAccountCreationService } from './accounts/creation.service';
import { GoogleAdsAccountDiscoveryService } from './accounts/discovery.service';
import { GoogleAdsOnboardingService } from './accounts/onboarding.service';
import { GoogleAdsAccountProviderService } from './accounts/provider.service';
import { GoogleAdsAdGroupsController } from './ad-groups/ad-groups.controller';
import { GoogleAdsAdGroupCreationService } from './ad-groups/creation.service';
import { GoogleAdsAdGroupProviderService } from './ad-groups/provider.service';
import { GoogleAdsOAuthCallbackController } from './auth/callback.controller';
import { GoogleAdsOAuthService } from './auth/oauth.service';
import { GoogleAdsStateService } from './auth/state.service';
import { TokenEncryptionService } from './auth/token-encryption.service';
import { GoogleAdsCampaignsController } from './campaigns/campaigns.controller';
import { GoogleAdsCampaignCreationService } from './campaigns/creation.service';
import { GoogleAdsCampaignDiscoveryService } from './campaigns/discovery.service';
import { GoogleAdsCampaignEditProviderService } from './campaigns/edit-provider.service';
import { GoogleAdsCampaignManagementController } from './campaigns/management.controller';
import { GoogleAdsCampaignManagementService } from './campaigns/management.service';
import { GoogleAdsCampaignProviderService } from './campaigns/provider.service';
import { GoogleAdsClient } from './client/google-ads.client';
import { GoogleAdsHttpService } from './client/http.service';
import { GoogleAdsReportingController } from './reporting/reporting.controller';
import { GoogleAdsReportingService } from './reporting/reporting.service';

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
    GoogleAdsAccountsController,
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
    GoogleAdsAccountDiscoveryService,
    GoogleAdsConnectionsService,
    GoogleAdsHttpService,
    GoogleAdsClient,
    GoogleAdsOAuthService,
    GoogleAdsOnboardingService,
    GoogleAdsStateService,
    TokenEncryptionService,
  ],
})
export class GoogleAdsModule {}
