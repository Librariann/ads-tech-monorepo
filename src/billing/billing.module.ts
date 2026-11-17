import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdAccount } from '../database/entities/advertising.entity';
import { GoogleAdsAccountCreation } from '../database/entities/google-ads-account-creation.entity';
import {
  BillingPaymentAttempt,
  BillingTransaction,
  Plan,
  PlanEntitlement,
  Subscription,
  UsageEvent,
} from '../database/entities/billing.entity';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { CurrentSubscriptionService } from './current-subscription.service';
import { EntitlementService } from './entitlement.service';
import { PlanSeedService } from './plan-seed.service';
import { BillingController } from './billing.controller';
import { MockPaymentService } from './mock-payment.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Plan,
      PlanEntitlement,
      Subscription,
      BillingPaymentAttempt,
      BillingTransaction,
      UsageEvent,
      WorkspaceMember,
      AdAccount,
      GoogleAdsAccountCreation,
    ]),
  ],
  controllers: [BillingController],
  providers: [
    PlanSeedService,
    CurrentSubscriptionService,
    EntitlementService,
    MockPaymentService,
  ],
  exports: [CurrentSubscriptionService, EntitlementService],
})
export class BillingModule {}
