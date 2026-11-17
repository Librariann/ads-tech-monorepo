import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, ILike, In, MoreThan } from 'typeorm';
import {
  BillingPaymentAttempt,
  Plan,
  Subscription,
} from '../database/entities/billing.entity';
import {
  AuditActorType,
  BillingTransactionStatus,
  PaymentProvider,
  SubscriptionStatus,
  WorkspaceMemberStatus,
  WorkspaceStatus,
} from '../database/entities/enums';
import { AuditLog } from '../database/entities/reporting.entity';
import {
  Workspace,
  WorkspaceMember,
} from '../database/entities/workspace.entity';
import { User } from '../users/entities/user.entity';
import { addMonths } from '../database/seeds/plan.seed';
import { ListUsersDto } from './dto/list-users.dto';
import {
  GrantManualSubscriptionDto,
  RevokeManualSubscriptionDto,
} from './dto/manual-subscription.dto';

const OPEN_STATUSES = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];
const GRANT_ACTION = 'manual_subscription.grant';
const REVOKE_ACTION = 'manual_subscription.revoke';

@Injectable()
export class AdminService {
  constructor(private readonly dataSource: DataSource) {}

  async listUsers(query: ListUsersDto) {
    const search = query.query?.trim();
    const [users, total] = await this.dataSource
      .getRepository(User)
      .findAndCount({
        where: search
          ? [
              { email: ILike(`%${search}%`) },
              { displayName: ILike(`%${search}%`) },
            ]
          : undefined,
        order: { createdAt: 'DESC', id: 'DESC' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        withDeleted: true,
      });
    const userIds = users.map((user) => user.id);
    const memberships = userIds.length
      ? await this.dataSource.getRepository(WorkspaceMember).find({
          where: { userId: In(userIds), status: WorkspaceMemberStatus.ACTIVE },
          relations: { workspace: true },
        })
      : [];
    const workspaceIds = [
      ...new Set(memberships.map((item) => item.workspaceId)),
    ];
    const subscriptions = workspaceIds.length
      ? await this.dataSource.getRepository(Subscription).find({
          where: { workspaceId: In(workspaceIds), status: In(OPEN_STATUSES) },
          relations: { plan: true },
        })
      : [];
    const subscriptionsByWorkspace = new Map(
      subscriptions.map((item) => [item.workspaceId, item]),
    );
    const now = new Date();

    return {
      items: users.map((user) => ({
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        status: user.status,
        isPlatformAdmin: user.isPlatformAdmin,
        createdAt: user.createdAt,
        workspaces: memberships
          .filter((item) => item.userId === user.id)
          .map((membership) => {
            const subscription = subscriptionsByWorkspace.get(
              membership.workspaceId,
            );
            return {
              id: membership.workspace.id,
              name: membership.workspace.name,
              status: membership.workspace.status,
              role: membership.role,
              subscription: subscription
                ? {
                    id: subscription.id,
                    planCode: subscription.plan.code,
                    planName: subscription.plan.name,
                    provider: subscription.provider,
                    status:
                      subscription.currentPeriodEnd <= now
                        ? SubscriptionStatus.EXPIRED
                        : subscription.status,
                    currentPeriodEnd: subscription.currentPeriodEnd,
                  }
                : null,
            };
          }),
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async listPlans() {
    const plans = await this.dataSource.getRepository(Plan).find({
      where: { isActive: true },
      order: { priceAmount: 'ASC' },
    });
    return plans.map((plan) => ({
      code: plan.code,
      name: plan.name,
      billingInterval: plan.billingInterval,
      priceAmount: Number(plan.priceAmount),
      currency: plan.currency,
    }));
  }

  grant(workspaceId: string, actorId: string, dto: GrantManualSubscriptionDto) {
    const endsAt = new Date(dto.endsAt);

    return this.dataSource.transaction(async (manager) => {
      const workspace = await this.lockWorkspace(manager, workspaceId);
      const replay = await this.findReplay(
        manager,
        dto.requestId,
        GRANT_ACTION,
        workspaceId,
      );
      if (replay) {
        this.assertSameRequest(replay, dto.reason.trim(), dto.planCode, endsAt);
        return replay.response;
      }
      const now = new Date();
      if (
        Number.isNaN(endsAt.getTime()) ||
        endsAt <= now ||
        endsAt.getTime() - now.getTime() > 366 * 24 * 60 * 60 * 1000
      ) {
        throw new BadRequestException(
          'End date must be within the next 366 days',
        );
      }
      this.assertReason(dto.reason);
      if (workspace.status !== WorkspaceStatus.ACTIVE) {
        throw new ConflictException('Workspace is not active');
      }
      await this.assertNoPendingPayment(manager, workspaceId);

      const plan = await manager.getRepository(Plan).findOneBy({
        code: dto.planCode,
        isActive: true,
      });
      if (!plan) throw new NotFoundException('Plan not found');

      const previous = await this.lockOpenSubscription(manager, workspaceId);
      this.assertManualReplacement(previous);
      const beforeValue = this.subscriptionSnapshot(previous);
      if (previous) {
        previous.status = SubscriptionStatus.CANCELED;
        previous.canceledAt = now;
        await manager.save(previous);
      }

      const subscription = await manager.save(
        manager.create(Subscription, {
          workspaceId,
          planId: plan.id,
          provider: PaymentProvider.MANUAL,
          status: SubscriptionStatus.ACTIVE,
          currentPeriodStart: now,
          currentPeriodEnd: endsAt,
          cancelAtPeriodEnd: false,
        }),
      );
      const response = this.toResult(subscription, plan);
      await this.writeAudit(manager, {
        workspaceId,
        actorId,
        requestId: dto.requestId,
        action: GRANT_ACTION,
        reason: dto.reason.trim(),
        beforeValue,
        response,
      });
      return response;
    });
  }

  revoke(
    workspaceId: string,
    actorId: string,
    dto: RevokeManualSubscriptionDto,
  ) {
    return this.dataSource.transaction(async (manager) => {
      await this.lockWorkspace(manager, workspaceId);
      const replay = await this.findReplay(
        manager,
        dto.requestId,
        REVOKE_ACTION,
        workspaceId,
      );
      if (replay) {
        this.assertSameRequest(replay, dto.reason.trim());
        return replay.response;
      }
      this.assertReason(dto.reason);
      await this.assertNoPendingPayment(manager, workspaceId);

      const now = new Date();
      const previous = await this.lockOpenSubscription(manager, workspaceId);
      if (!previous || previous.provider !== PaymentProvider.MANUAL) {
        throw new ConflictException('No manual subscription to revoke');
      }
      const starter = await manager.getRepository(Plan).findOneByOrFail({
        code: 'starter',
        isActive: true,
      });
      if (previous.planId === starter.id && previous.currentPeriodEnd > now) {
        throw new ConflictException('Starter is already active');
      }

      const beforeValue = this.subscriptionSnapshot(previous);
      previous.status = SubscriptionStatus.CANCELED;
      previous.canceledAt = now;
      await manager.save(previous);
      const subscription = await manager.save(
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
      const response = this.toResult(subscription, starter);
      await this.writeAudit(manager, {
        workspaceId,
        actorId,
        requestId: dto.requestId,
        action: REVOKE_ACTION,
        reason: dto.reason.trim(),
        beforeValue,
        response,
      });
      return response;
    });
  }

  private async lockWorkspace(manager: EntityManager, workspaceId: string) {
    const workspace = await manager.getRepository(Workspace).findOne({
      where: { id: workspaceId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!workspace) throw new NotFoundException('Workspace not found');
    return workspace;
  }

  private lockOpenSubscription(manager: EntityManager, workspaceId: string) {
    return manager.getRepository(Subscription).findOne({
      where: { workspaceId, status: In(OPEN_STATUSES) },
      lock: { mode: 'pessimistic_write' },
      order: { createdAt: 'DESC' },
    });
  }

  private assertManualReplacement(previous: Subscription | null) {
    if (previous && previous.provider !== PaymentProvider.MANUAL) {
      throw new ConflictException(
        'Paid subscription must be canceled at its provider first',
      );
    }
  }

  private async assertNoPendingPayment(
    manager: EntityManager,
    workspaceId: string,
  ) {
    const pending = await manager.getRepository(BillingPaymentAttempt).exist({
      where: {
        workspaceId,
        status: BillingTransactionStatus.PENDING,
        expiresAt: MoreThan(new Date()),
      },
    });
    if (pending) throw new ConflictException('Payment is in progress');
  }

  private async findReplay(
    manager: EntityManager,
    requestId: string,
    action: string,
    workspaceId: string,
  ) {
    const audit = await manager
      .getRepository(AuditLog)
      .findOneBy({ requestId });
    if (!audit) return null;
    if (audit.action !== action || audit.workspaceId !== workspaceId) {
      throw new ConflictException('Request ID was already used');
    }
    return audit.afterValue as {
      response: ReturnType<AdminService['toResult']>;
      reason: string;
    };
  }

  private assertSameRequest(
    stored: { response: ReturnType<AdminService['toResult']>; reason: string },
    reason: string,
    planCode?: string,
    endsAt?: Date,
  ) {
    if (
      stored.reason !== reason ||
      (planCode && stored.response.planCode !== planCode) ||
      (endsAt &&
        new Date(stored.response.currentPeriodEnd).getTime() !==
          endsAt.getTime())
    ) {
      throw new ConflictException(
        'Request ID was already used with different data',
      );
    }
  }

  private assertReason(reason: string) {
    if (reason.trim().length < 10) {
      throw new BadRequestException('Reason must be at least 10 characters');
    }
  }

  private subscriptionSnapshot(subscription: Subscription | null) {
    return subscription
      ? {
          subscriptionId: subscription.id,
          planId: subscription.planId,
          provider: subscription.provider,
          status: subscription.status,
          currentPeriodEnd: subscription.currentPeriodEnd,
        }
      : undefined;
  }

  private toResult(subscription: Subscription, plan: Plan) {
    return {
      workspaceId: subscription.workspaceId,
      subscriptionId: subscription.id,
      planCode: plan.code,
      provider: subscription.provider,
      status: subscription.status,
      currentPeriodStart: subscription.currentPeriodStart,
      currentPeriodEnd: subscription.currentPeriodEnd,
    };
  }

  private async writeAudit(
    manager: EntityManager,
    input: {
      workspaceId: string;
      actorId: string;
      requestId: string;
      action: string;
      reason: string;
      beforeValue?: Record<string, unknown>;
      response: ReturnType<AdminService['toResult']>;
    },
  ) {
    await manager.save(
      manager.create(AuditLog, {
        workspaceId: input.workspaceId,
        actorUserId: input.actorId,
        actorType: AuditActorType.ADMIN,
        action: input.action,
        entityType: 'subscription',
        entityId: input.response.subscriptionId,
        requestId: input.requestId,
        beforeValue: input.beforeValue,
        afterValue: { response: input.response, reason: input.reason },
      }),
    );
  }
}
