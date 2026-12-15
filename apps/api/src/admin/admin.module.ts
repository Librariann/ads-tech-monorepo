import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PlatformAdminGuard } from './platform-admin.guard';
import { ManualSubscriptionExpiryService } from './manual-subscription-expiry.service';

@Module({
  controllers: [AdminController],
  providers: [
    AdminService,
    PlatformAdminGuard,
    ManualSubscriptionExpiryService,
  ],
})
export class AdminModule {}
