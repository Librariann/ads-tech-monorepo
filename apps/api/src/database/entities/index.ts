import { OAuthAccount } from '../../users/entities/oauth-account.entity';
import { GoogleAdsAccountCreation } from './google-ads-account-creation.entity';
import { GoogleAdsCampaignCreation } from './google-ads-campaign-creation.entity';
import { GoogleAdsCampaignUpdate } from './google-ads-campaign-update.entity';
import { GoogleAdsManagedAd } from './google-ads-managed-ad.entity';
import { GoogleAdsAdGroupCreation } from './google-ads-ad-group-creation.entity';
import { NaverAdsOperation } from './naver-ads-operation.entity';
import { User } from '../../users/entities/user.entity';
import { AdAccount, AdPlatformConnection, SyncJob } from './advertising.entity';
import {
  BillingPaymentAttempt,
  BillingTransaction,
  BillingWebhookEvent,
  Plan,
  PlanEntitlement,
  Subscription,
  UsageEvent,
} from './billing.entity';
import {
  Campaign,
  CampaignBudgetAllocation,
  CampaignDestination,
  CampaignTargetRule,
  CampaignVersion,
  Creative,
  CreativeAsset,
} from './campaign.entity';
import {
  AiAnalysis,
  Recommendation,
  RecommendationEvent,
} from './insight.entity';
import { DailyPerformance } from './performance.entity';
import {
  PlatformOperationAttempt,
  PlatformCampaignBinding,
  PublishJob,
  PublishTask,
  PublishTaskStep,
} from './publishing.entity';
import { AuditLog, Report, ReportDelivery } from './reporting.entity';
import {
  BusinessProfile,
  Workspace,
  WorkspaceMember,
} from './workspace.entity';

export const databaseEntities = [
  User,
  OAuthAccount,
  Workspace,
  WorkspaceMember,
  BusinessProfile,
  Plan,
  PlanEntitlement,
  Subscription,
  BillingPaymentAttempt,
  BillingTransaction,
  BillingWebhookEvent,
  UsageEvent,
  AdPlatformConnection,
  AdAccount,
  GoogleAdsAccountCreation,
  GoogleAdsCampaignCreation,
  GoogleAdsCampaignUpdate,
  GoogleAdsManagedAd,
  GoogleAdsAdGroupCreation,
  NaverAdsOperation,
  SyncJob,
  Campaign,
  CampaignVersion,
  CampaignBudgetAllocation,
  CampaignTargetRule,
  CampaignDestination,
  Creative,
  CreativeAsset,
  PublishJob,
  PublishTask,
  PublishTaskStep,
  PlatformOperationAttempt,
  PlatformCampaignBinding,
  DailyPerformance,
  AiAnalysis,
  Recommendation,
  RecommendationEvent,
  Report,
  ReportDelivery,
  AuditLog,
];
