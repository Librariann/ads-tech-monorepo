import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BillingModule } from '../billing/billing.module';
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
import { GoogleAdsStateService } from './google-ads-state.service';
import { TokenEncryptionService } from './token-encryption.service';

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
  controllers: [GoogleAdsController, GoogleAdsOAuthCallbackController],
  providers: [
    GoogleAdsApiService,
    GoogleAdsConnectionsService,
    GoogleAdsHttpService,
    GoogleAdsOAuthService,
    GoogleAdsStateService,
    TokenEncryptionService,
  ],
})
export class GoogleAdsModule {}
