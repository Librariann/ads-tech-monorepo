import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  BillingPaymentAttempt,
  BillingTransaction,
  Plan,
  Subscription,
} from '../database/entities/billing.entity';
import {
  BillingTransactionStatus,
  BillingTransactionType,
  PaymentProvider,
  SubscriptionStatus,
} from '../database/entities/enums';
import { Workspace } from '../database/entities/workspace.entity';
import { addMonths } from '../database/seeds/plan.seed';
import { ConfirmPaymentDto } from './dto/confirm-payment.dto';
import { PreparePaymentDto } from './dto/prepare-payment.dto';

const OPEN_SUBSCRIPTION_STATUSES = [
  SubscriptionStatus.TRIALING,
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.PAST_DUE,
];
const ATTEMPT_TTL_MS = 15 * 60 * 1000;

@Injectable()
export class MockPaymentService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
  ) {}

  async getSummary(workspaceId: string) {
    const [current, plans] = await Promise.all([
      this.dataSource.getRepository(Subscription).findOne({
        where: {
          workspaceId,
          status: In(OPEN_SUBSCRIPTION_STATUSES),
        },
        relations: { plan: true },
        order: { createdAt: 'DESC' },
      }),
      this.dataSource.getRepository(Plan).find({
        where: { isActive: true },
        order: { priceAmount: 'ASC' },
      }),
    ]);

    return {
      currentPlanCode: current?.plan.code ?? null,
      currentPeriodEnd: current?.currentPeriodEnd ?? null,
      plans: plans.map((plan) => ({
        code: plan.code,
        name: plan.name,
        billingInterval: plan.billingInterval,
        priceAmount: Number(plan.priceAmount),
        currency: plan.currency,
      })),
    };
  }

  async prepare(workspaceId: string, dto: PreparePaymentDto) {
    this.assertEnabled();

    return this.dataSource.transaction(async (manager) => {
      await this.lockWorkspace(manager, workspaceId);
      const attempts = manager.getRepository(BillingPaymentAttempt);
      const existing = await attempts.findOne({
        where: { workspaceId, idempotencyKey: dto.idempotencyKey },
        relations: { plan: true },
      });

      if (existing) {
        if (existing.plan.code !== dto.planCode) {
          throw new ConflictException(
            'The idempotency key was already used for another payment',
          );
        }
        if (
          existing.status === BillingTransactionStatus.PENDING &&
          existing.expiresAt <= new Date()
        ) {
          existing.status = BillingTransactionStatus.CANCELED;
          await attempts.save(existing);
        }
        return this.toPreparedResponse(existing);
      }

      await attempts
        .createQueryBuilder()
        .update()
        .set({ status: BillingTransactionStatus.CANCELED })
        .where('workspace_id = :workspaceId', { workspaceId })
        .andWhere('status = :status', {
          status: BillingTransactionStatus.PENDING,
        })
        .andWhere('expires_at <= :now', { now: new Date() })
        .execute();

      const pending = await attempts.findOneBy({
        workspaceId,
        status: BillingTransactionStatus.PENDING,
      });
      if (pending) {
        throw new ConflictException('Another payment is already in progress');
      }

      const plan = await manager.getRepository(Plan).findOneBy({
        code: dto.planCode,
        isActive: true,
      });
      if (!plan || Number(plan.priceAmount) <= 0) {
        throw new NotFoundException('Paid plan not found');
      }

      const current = await this.lockCurrentSubscription(manager, workspaceId);
      if (current?.planId === plan.id) {
        throw new ConflictException('The workspace already uses this plan');
      }

      const now = new Date();
      const attempt = await attempts.save(
        attempts.create({
          workspaceId,
          planId: plan.id,
          plan,
          provider: PaymentProvider.PAY_REHEARSAL,
          idempotencyKey: dto.idempotencyKey,
          orderId: `MOCK-${workspaceId}-${randomUUID()}`,
          status: BillingTransactionStatus.PENDING,
          amount: plan.priceAmount,
          currency: plan.currency,
          expiresAt: new Date(now.getTime() + ATTEMPT_TTL_MS),
        }),
      );

      return this.toPreparedResponse(attempt);
    });
  }

  async confirm(workspaceId: string, dto: ConfirmPaymentDto) {
    this.assertEnabled();

    return this.dataSource.transaction(async (manager) => {
      await this.lockWorkspace(manager, workspaceId);
      const attempt = await manager
        .getRepository(BillingPaymentAttempt)
        .createQueryBuilder('attempt')
        .setLock('pessimistic_write', undefined, ['attempt'])
        .leftJoinAndSelect('attempt.plan', 'plan')
        .where('attempt.workspace_id = :workspaceId', { workspaceId })
        .andWhere('attempt.idempotency_key = :idempotencyKey', {
          idempotencyKey: dto.idempotencyKey,
        })
        .getOne();

      if (!attempt) {
        throw new NotFoundException('Payment attempt not found');
      }
      if (attempt.orderId !== dto.orderId) {
        throw new ConflictException('Payment order does not match');
      }
      if (attempt.status !== BillingTransactionStatus.PENDING) {
        const subscription =
          attempt.status === BillingTransactionStatus.SUCCEEDED
            ? await manager.getRepository(Subscription).findOneBy({
                provider: PaymentProvider.PAY_REHEARSAL,
                providerSubscriptionId: `pay-rehearsal:${attempt.orderId}`,
              })
            : undefined;
        return this.toConfirmationResponse(attempt, subscription ?? undefined);
      }
      if (attempt.expiresAt <= new Date()) {
        throw new ConflictException('Payment attempt has expired');
      }
      if (!dto.testMode || Number(attempt.amount) !== dto.amount) {
        throw new BadRequestException('Payment result verification failed');
      }

      if (dto.status === 'success') {
        return this.completePayment(manager, attempt, dto);
      }

      attempt.status =
        dto.status === 'failed'
          ? BillingTransactionStatus.FAILED
          : dto.status === 'cancelled'
          ? BillingTransactionStatus.CANCELED
          : BillingTransactionStatus.PENDING;
      attempt.providerPaymentId = dto.paymentId;
      attempt.providerResult = this.toProviderResult(dto);
      await manager.save(attempt);

      if (dto.status !== 'pending') {
        await this.recordTransaction(manager, attempt, dto);
      }

      return this.toConfirmationResponse(attempt);
    });
  }

  private async completePayment(
    manager: EntityManager,
    attempt: BillingPaymentAttempt,
    dto: ConfirmPaymentDto,
  ) {
    if (!dto.paymentId || !dto.approvedAt) {
      throw new BadRequestException(
        'Successful payment requires paymentId and approvedAt',
      );
    }

    const approvedAt = new Date(dto.approvedAt);
    if (Number.isNaN(approvedAt.getTime())) {
      throw new BadRequestException('Invalid approval time');
    }

    const current = await this.lockCurrentSubscription(
      manager,
      attempt.workspaceId,
    );
    if (current) {
      current.status = SubscriptionStatus.CANCELED;
      current.canceledAt = approvedAt;
      current.cancelAtPeriodEnd = false;
      await manager.save(current);
    }

    const subscription = await manager.save(
      manager.create(Subscription, {
        workspaceId: attempt.workspaceId,
        planId: attempt.planId,
        provider: PaymentProvider.PAY_REHEARSAL,
        providerSubscriptionId: `pay-rehearsal:${attempt.orderId}`,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: approvedAt,
        currentPeriodEnd: addMonths(approvedAt, 1),
        cancelAtPeriodEnd: false,
      }),
    );

    attempt.status = BillingTransactionStatus.SUCCEEDED;
    attempt.providerPaymentId = dto.paymentId;
    attempt.providerResult = this.toProviderResult(dto);
    await manager.save(attempt);
    await manager.save(
      manager.create(BillingTransaction, {
        workspaceId: attempt.workspaceId,
        subscriptionId: subscription.id,
        type: BillingTransactionType.CHARGE,
        status: BillingTransactionStatus.SUCCEEDED,
        amount: attempt.amount,
        currency: attempt.currency,
        providerTransactionId: `pay-rehearsal:${dto.paymentId}`,
        occurredAt: approvedAt,
        metadata: {
          orderId: attempt.orderId,
          idempotencyKey: attempt.idempotencyKey,
          testMode: true,
        },
      }),
    );

    return this.toConfirmationResponse(attempt, subscription);
  }

  private async recordTransaction(
    manager: EntityManager,
    attempt: BillingPaymentAttempt,
    dto: ConfirmPaymentDto,
  ) {
    await manager.save(
      manager.create(BillingTransaction, {
        workspaceId: attempt.workspaceId,
        type: BillingTransactionType.CHARGE,
        status: attempt.status,
        amount: attempt.amount,
        currency: attempt.currency,
        providerTransactionId: `pay-rehearsal:${attempt.orderId}`,
        failureCode: dto.code,
        failureMessage: dto.message ?? dto.reason,
        occurredAt: new Date(),
        metadata: {
          orderId: attempt.orderId,
          idempotencyKey: attempt.idempotencyKey,
          testMode: true,
        },
      }),
    );
  }

  private lockWorkspace(manager: EntityManager, workspaceId: string) {
    return manager
      .getRepository(Workspace)
      .createQueryBuilder('workspace')
      .setLock('pessimistic_write')
      .where('workspace.id = :workspaceId', { workspaceId })
      .getOneOrFail();
  }

  private lockCurrentSubscription(manager: EntityManager, workspaceId: string) {
    return manager.getRepository(Subscription).findOne({
      where: {
        workspaceId,
        status: In(OPEN_SUBSCRIPTION_STATUSES),
      },
      order: { createdAt: 'DESC' },
      lock: { mode: 'pessimistic_write' },
    });
  }

  private assertEnabled() {
    const explicitlyEnabled =
      this.configService.get<string>('PAY_REHEARSAL_ENABLED') === 'true';
    const production =
      this.configService.get<string>('NODE_ENV') === 'production';
    if (production && !explicitlyEnabled) {
      throw new ServiceUnavailableException('Mock payments are disabled');
    }
  }

  private toPreparedResponse(attempt: BillingPaymentAttempt) {
    return {
      attemptId: attempt.id,
      idempotencyKey: attempt.idempotencyKey,
      orderId: attempt.orderId,
      orderName: `${attempt.plan.name} ${
        attempt.plan.billingInterval === 'month' ? '월간' : '연간'
      } 플랜`,
      amount: Number(attempt.amount),
      currency: attempt.currency,
      status: attempt.status,
      expiresAt: attempt.expiresAt,
    };
  }

  private toConfirmationResponse(
    attempt: BillingPaymentAttempt,
    subscription?: Subscription,
  ) {
    return {
      attemptId: attempt.id,
      orderId: attempt.orderId,
      status: attempt.status,
      paymentId: attempt.providerPaymentId,
      planCode: attempt.plan.code,
      subscriptionId: subscription?.id,
      currentPeriodEnd: subscription?.currentPeriodEnd,
    };
  }

  private toProviderResult(dto: ConfirmPaymentDto) {
    return {
      status: dto.status,
      orderId: dto.orderId,
      amount: dto.amount,
      method: dto.method,
      testMode: dto.testMode,
      paymentId: dto.paymentId,
      approvedAt: dto.approvedAt,
      code: dto.code,
      message: dto.message,
      reason: dto.reason,
    };
  }
}
