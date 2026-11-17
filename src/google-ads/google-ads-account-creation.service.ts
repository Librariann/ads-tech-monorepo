import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { ActiveSubscriptionRequiredException } from '../billing/entitlement-errors';
import { EntitlementService } from '../billing/entitlement.service';
import { EntitlementResource } from '../database/entities/enums';
import {
  GoogleAdsAccountCreation,
  RESERVED_CREATION_STATUSES,
} from '../database/entities/google-ads-account-creation.entity';
import { Workspace } from '../database/entities/workspace.entity';
import {
  CreateGoogleAdsAccountDto,
  InvitationConsentDto,
} from './dto/create-google-ads-account.dto';
import {
  CreationAvailability,
  GoogleAdsAccountProviderService,
  GoogleAdsCreationError,
  GoogleAdsManagerContext,
} from './google-ads-account-provider.service';

export function creationRequestHash(input: CreateGoogleAdsAccountDto) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        name: input.name.trim(),
        currencyCode: input.currencyCode,
        timeZone: input.timeZone,
        invitationEmail: input.invitationEmail.trim(),
        invitationConsent: input.invitationConsent,
      }),
    )
    .digest('hex');
}

export function creationResponse(row: GoogleAdsAccountCreation) {
  return {
    id: row.id,
    requestId: row.requestId,
    status: row.status,
    name: row.name,
    currencyCode: row.currencyCode,
    timeZone: row.timeZone,
    invitationEmail: row.invitationEmail,
    ...(row.customerId ? { customerId: row.customerId } : {}),
    invitationStatus: row.invitationStatus,
    ...(row.errorCode ? { errorCode: row.errorCode } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
export type CreationResponse = ReturnType<typeof creationResponse>;

@Injectable()
export class GoogleAdsAccountCreationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly provider: GoogleAdsAccountProviderService,
    @InjectRepository(GoogleAdsAccountCreation)
    private readonly journal: Repository<GoogleAdsAccountCreation>,
  ) {}

  async availability(workspaceId: string): Promise<{
    availability: CreationAvailability;
    code?: string;
    latestRequest?: CreationResponse;
  }> {
    const latest = await this.journal.findOne({
      where: { workspaceId },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const latestRequest = latest
      ? { latestRequest: creationResponse(latest) }
      : {};
    try {
      await this.entitlement.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
      );
    } catch (error) {
      if (error instanceof ActiveSubscriptionRequiredException) {
        return {
          availability: 'subscription_required',
          code: 'ACTIVE_SUBSCRIPTION_REQUIRED',
          ...latestRequest,
        };
      }
      return {
        availability: 'temporarily_unavailable',
        code: 'GOOGLE_ADS_ENTITLEMENT_UNAVAILABLE',
        ...latestRequest,
      };
    }
    try {
      await this.provider.prepare();
      return { availability: 'available', ...latestRequest };
    } catch (error) {
      const safe = this.provider.classify(error);
      return {
        availability: safe.availability,
        code: safe.code,
        ...latestRequest,
      };
    }
  }

  async create(
    workspaceId: string,
    userId: string,
    input: CreateGoogleAdsAccountDto,
  ): Promise<CreationResponse> {
    this.requireConsent(input);
    const replay = await this.findReplay(this.journal, workspaceId, input);
    if (replay) return creationResponse(replay);
    let context: GoogleAdsManagerContext;
    try {
      await this.assertNoUnresolved(this.journal, workspaceId);
      await this.entitlement.assertCanConsume(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        1,
      );
    } catch (error) {
      const concurrentReplay = await this.findReplay(
        this.journal,
        workspaceId,
        input,
      );
      if (concurrentReplay) return creationResponse(concurrentReplay);
      throw error;
    }
    try {
      context = await this.provider.prepare(input);
    } catch (error) {
      const concurrentReplay = await this.findReplay(
        this.journal,
        workspaceId,
        input,
      );
      if (concurrentReplay) return creationResponse(concurrentReplay);
      throw this.unavailable(error);
    }
    const reservation = await this.dataSource.transaction(async (manager) => {
      await this.lockWorkspace(manager, workspaceId);
      const repository = manager.getRepository(GoogleAdsAccountCreation);
      const existing = await this.findReplay(repository, workspaceId, input);
      if (existing) return { row: existing, reserved: false };
      await this.assertNoUnresolved(repository, workspaceId);
      await this.entitlement.assertCanConsume(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        1,
        manager,
      );
      // Commit the reservation before any external write. A crash from here blocks automatic retries.
      const row = await repository.save(
        repository.create({
          workspaceId,
          userId,
          requestId: input.requestId,
          requestHash: creationRequestHash(input),
          name: input.name.trim(),
          currencyCode: input.currencyCode,
          timeZone: input.timeZone,
          invitationEmail: input.invitationEmail.trim(),
          status: 'creating',
          invitationStatus: 'pending',
          customerId: null,
          errorCode: 'GOOGLE_ADS_ACCOUNT_CREATION_IN_PROGRESS',
        }),
      );
      return { row, reserved: true };
    });
    let row = reservation.row;
    if (!reservation.reserved) return creationResponse(row);

    let customerId: string;
    try {
      customerId = await this.provider.create(context, row);
    } catch (error) {
      const safe = this.provider.classify(error);
      const changes: Partial<GoogleAdsAccountCreation> = {
        status: safe.uncertain ? 'unknown' : 'failed',
        invitationStatus: safe.uncertain ? 'unknown' : 'failed',
        errorCode: safe.uncertain
          ? 'GOOGLE_ADS_ACCOUNT_CREATION_UNKNOWN'
          : safe.code,
      };
      try {
        row = await this.update(workspaceId, row.id, changes);
      } catch {
        return this.persistenceUnknown(row);
      }
      return creationResponse(row);
    }
    try {
      row = await this.update(workspaceId, row.id, {
        customerId,
        status: 'created',
        errorCode: null,
      });
    } catch {
      // Do not send an invitation until the external customer ID is durably recorded.
      return this.persistenceUnknown({ ...row, customerId });
    }
    return this.sendInvitation(row, context, false);
  }

  async retryInvitation(
    workspaceId: string,
    id: string,
    input: InvitationConsentDto,
  ) {
    this.requireConsent(input);
    const existing = await this.journal.findOne({ where: { id, workspaceId } });
    this.assertRetryable(existing);
    await this.entitlement.check(
      workspaceId,
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    let context: GoogleAdsManagerContext;
    try {
      context = await this.provider.managerContext();
    } catch (error) {
      throw this.unavailable(error);
    }
    const row = await this.dataSource.transaction(async (manager) => {
      await this.lockWorkspace(manager, workspaceId);
      const row = await manager.findOne(GoogleAdsAccountCreation, {
        where: { id, workspaceId },
      });
      this.assertRetryable(row);
      await this.entitlement.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
        manager,
      );
      row.invitationStatus = 'unknown';
      row.errorCode = 'GOOGLE_ADS_INVITATION_UNKNOWN';
      return manager.save(row);
    });
    return this.sendInvitation(row, context, true);
  }

  private async findReplay(
    repository: Repository<GoogleAdsAccountCreation>,
    workspaceId: string,
    input: CreateGoogleAdsAccountDto,
  ) {
    const existing = await repository.findOne({
      where: { workspaceId, requestId: input.requestId },
      select: { id: true, requestHash: true },
    });
    if (!existing) return null;
    if (existing.requestHash !== creationRequestHash(input)) {
      throw new ConflictException({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_REQUEST_MISMATCH',
        message:
          'This request ID was already used for different account details',
      });
    }
    return repository.findOneOrFail({
      where: { id: existing.id, workspaceId },
    });
  }

  private async assertNoUnresolved(
    repository: Repository<GoogleAdsAccountCreation>,
    workspaceId: string,
  ) {
    if (
      await repository.findOne({
        where: { workspaceId, status: In(RESERVED_CREATION_STATUSES) },
      })
    ) {
      throw new ConflictException({
        code: 'GOOGLE_ADS_ACCOUNT_CREATION_IN_PROGRESS',
        message:
          'An account creation is already in progress or awaiting connection',
      });
    }
  }

  private assertRetryable(row: GoogleAdsAccountCreation | null) {
    if (!row)
      throw new NotFoundException('Google Ads creation request not found');
    if (
      row.status !== 'created' ||
      !row.customerId ||
      row.invitationStatus !== 'failed'
    ) {
      throw new ConflictException({
        code: 'GOOGLE_ADS_INVITATION_RETRY_NOT_ALLOWED',
        message: 'Only a known failed invitation can be retried',
      });
    }
  }

  private async sendInvitation(
    row: GoogleAdsAccountCreation,
    context: GoogleAdsManagerContext,
    claimed: boolean,
  ) {
    if (!claimed) {
      try {
        row = await this.update(row.workspaceId, row.id, {
          invitationStatus: 'unknown',
          errorCode: 'GOOGLE_ADS_INVITATION_UNKNOWN',
        });
      } catch {
        return this.persistenceUnknown(row);
      }
    }
    let changes: Partial<GoogleAdsAccountCreation>;
    try {
      await this.provider.invite(context, row.customerId, row.invitationEmail);
      changes = { invitationStatus: 'sent', errorCode: null };
    } catch (error) {
      const safe = this.provider.classify(error);
      changes = {
        invitationStatus: safe.uncertain ? 'unknown' : 'failed',
        errorCode: safe.uncertain ? 'GOOGLE_ADS_INVITATION_UNKNOWN' : safe.code,
      };
    }
    try {
      return creationResponse(
        await this.update(row.workspaceId, row.id, changes),
      );
    } catch {
      return this.persistenceUnknown(row);
    }
  }

  private update(
    workspaceId: string,
    id: string,
    changes: Partial<GoogleAdsAccountCreation>,
  ) {
    return this.dataSource.transaction(async (manager) => {
      await this.lockWorkspace(manager, workspaceId);
      const row = await manager.findOneOrFail(GoogleAdsAccountCreation, {
        where: { id, workspaceId },
      });
      return manager.save(Object.assign(row, changes));
    });
  }

  private async lockWorkspace(manager: EntityManager, workspaceId: string) {
    const workspace = await manager.findOne(Workspace, {
      where: { id: workspaceId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!workspace) throw new NotFoundException('Workspace not found');
  }

  private persistenceUnknown(row: GoogleAdsAccountCreation): CreationResponse {
    return creationResponse({
      ...row,
      status: row.status === 'creating' ? 'unknown' : row.status,
      invitationStatus: row.customerId ? 'unknown' : row.invitationStatus,
      errorCode: 'GOOGLE_ADS_ACCOUNT_CREATION_UNKNOWN',
    });
  }

  private unavailable(error: unknown) {
    const safe: GoogleAdsCreationError = this.provider.classify(error);
    return new ServiceUnavailableException({
      code: safe.code,
      message: 'Google Ads account creation is currently unavailable',
    });
  }

  private requireConsent(input: InvitationConsentDto) {
    if (input.invitationConsent !== true)
      throw new BadRequestException(
        'Explicit ADMIN invitation consent is required',
      );
  }
}
