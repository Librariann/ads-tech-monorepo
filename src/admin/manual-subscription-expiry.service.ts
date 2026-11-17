import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DataSource, In, LessThanOrEqual } from 'typeorm';
import { Plan, Subscription } from '../database/entities/billing.entity';
import {
  AuditActorType,
  PaymentProvider,
  SubscriptionStatus,
} from '../database/entities/enums';
import { AuditLog } from '../database/entities/reporting.entity';
import { Workspace } from '../database/entities/workspace.entity';
import { addMonths } from '../database/seeds/plan.seed';

const OPEN_STATUSES = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];

@Injectable()
export class ManualSubscriptionExpiryService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ManualSubscriptionExpiryService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly dataSource: DataSource) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.runOnce(), 60_000);
    this.timer.unref();
    void this.runOnce();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce() {
    if (this.running) return;
    this.running = true;
    try {
      while (true) {
        const expired = await this.dataSource.getRepository(Subscription).find({
          where: {
            provider: PaymentProvider.MANUAL,
            status: In(OPEN_STATUSES),
            currentPeriodEnd: LessThanOrEqual(new Date()),
          },
          select: { workspaceId: true },
          take: 100,
        });
        if (!expired.length) break;
        for (const item of expired) {
          await this.expireWorkspace(item.workspaceId);
        }
      }
    } catch (error) {
      this.logger.error('Unable to expire manual subscriptions', error);
    } finally {
      this.running = false;
    }
  }

  private async expireWorkspace(workspaceId: string) {
    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(Workspace).findOne({
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      const current = await manager.getRepository(Subscription).findOne({
        where: { workspaceId, status: In(OPEN_STATUSES) },
        lock: { mode: 'pessimistic_write' },
      });
      const now = new Date();
      if (
        !current ||
        current.provider !== PaymentProvider.MANUAL ||
        current.currentPeriodEnd > now
      ) {
        return;
      }

      const starter = await manager.getRepository(Plan).findOneByOrFail({
        code: 'starter',
        isActive: true,
      });
      current.status = SubscriptionStatus.EXPIRED;
      await manager.save(current);
      const replacement = await manager.save(
        manager.create(Subscription, {
          workspaceId,
          planId: starter.id,
          provider: PaymentProvider.MANUAL,
          status: SubscriptionStatus.ACTIVE,
          currentPeriodStart: now,
          currentPeriodEnd: addMonths(now, 1),
          cancelAtPeriodEnd: false,
        }),
      );
      await manager.save(
        manager.create(AuditLog, {
          workspaceId,
          actorType: AuditActorType.SYSTEM,
          action: 'manual_subscription.expired',
          entityType: 'subscription',
          entityId: replacement.id,
          beforeValue: {
            subscriptionId: current.id,
            planId: current.planId,
            provider: current.provider,
          },
          afterValue: {
            subscriptionId: replacement.id,
            planCode: starter.code,
            status: replacement.status,
          },
        }),
      );
    });
  }
}
