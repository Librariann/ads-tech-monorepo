import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, In, Repository } from 'typeorm';
import { EntitlementService } from '../billing/entitlement.service';
import { AdAccount } from '../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  EntitlementResource,
} from '../database/entities/enums';
import { GoogleAdsCampaignCreation } from '../database/entities/google-ads-campaign-creation.entity';
import { Workspace } from '../database/entities/workspace.entity';
import { CreateGoogleAdsCampaignDto } from './dto/create-google-ads-campaign.dto';
import { GoogleAdsCampaignProviderService } from './google-ads-campaign-provider.service';
import { GoogleAdsHttpError } from './google-ads-http.service';
import { normalizeSearchAd } from './google-ads-search-ad-input';

export function campaignRequestHash(input: CreateGoogleAdsCampaignDto) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        accountId: input.accountId,
        name: input.name.trim(),
        dailyBudgetMicros: input.dailyBudgetMicros,
        ...(input.searchAd !== undefined
          ? { searchAd: normalizeSearchAd(input.searchAd) }
          : {}),
      }),
    )
    .digest('hex');
}

export function campaignCreationResponse(row: GoogleAdsCampaignCreation) {
  return {
    requestId: row.requestId,
    accountId: row.accountId,
    status: row.status,
    name: row.name,
    dailyBudgetMicros: row.dailyBudgetMicros,
    currency: row.currency,
    customerId: row.customerId,
    campaignId: row.campaignId,
    budgetResourceName: row.budgetResourceName,
    searchAd: row.searchAd ?? null,
    adGroupId: row.adGroupId ?? null,
    adResourceName: row.adResourceName ?? null,
    keywordResourceNames: row.keywordResourceNames ?? [],
    errorCode: row.errorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class GoogleAdsCampaignCreationService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly provider: GoogleAdsCampaignProviderService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
    @InjectRepository(GoogleAdsCampaignCreation)
    private readonly journal: Repository<GoogleAdsCampaignCreation>,
  ) {}

  async get(workspaceId: string, requestId: string) {
    const row = await this.journal.findOne({
      where: { workspaceId, requestId },
    });
    if (!row)
      throw new NotFoundException('Campaign creation request not found');
    return campaignCreationResponse(row);
  }

  async details(workspaceId: string, requestId: string) {
    const row = await this.journal.findOne({
      where: { workspaceId, requestId },
    });
    if (!row || row.status !== 'created' || !row.searchAd)
      throw new NotFoundException('Created search ad request not found');
    const account = await this.accounts.findOne({
      where: this.accountWhere(workspaceId, row.accountId),
    });
    if (!account || account.externalAccountId !== row.customerId)
      throw new NotFoundException('Registered account not found');
    try {
      return await this.provider.details(await this.provider.prepare(account), {
        ...row,
        keywordResourceNames:
          row.currentKeywordResourceNames ?? row.keywordResourceNames,
      });
    } catch (error) {
      throw this.preflightError(error);
    }
  }

  async create(
    workspaceId: string,
    userId: string,
    input: CreateGoogleAdsCampaignDto,
  ) {
    this.provider.assertEnabled();
    if (input.searchAd !== undefined && !normalizeSearchAd(input.searchAd)) {
      throw new BadRequestException({ code: 'GOOGLE_ADS_SEARCH_AD_INVALID' });
    }
    const existing = await this.replay(this.journal, workspaceId, input);
    if (existing) return campaignCreationResponse(existing);
    const account = await this.accounts.findOne({
      where: this.accountWhere(workspaceId, input.accountId),
    });
    if (!account)
      throw new NotFoundException('Registered Google Ads account not found');
    await this.entitlement.check(
      workspaceId,
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    const context = await this.provider.prepare(account).catch((error) => {
      throw this.preflightError(error);
    });
    const reservation = await this.dataSource.transaction(async (manager) => {
      // Workspace lock serializes idempotency keys even across different accounts.
      const workspace = await manager.findOne(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!workspace) throw new NotFoundException();
      const repository = manager.getRepository(GoogleAdsCampaignCreation);
      const replay = await this.replay(repository, workspaceId, input);
      if (replay) return { row: replay, reserved: false };
      const locked = await manager.findOne(AdAccount, {
        where: this.accountWhere(workspaceId, input.accountId),
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !locked ||
        locked.connectionId !== account.connectionId ||
        locked.externalAccountId !== account.externalAccountId ||
        locked.loginCustomerId !== account.loginCustomerId ||
        locked.currency !== context.currency
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_ACCOUNT_CHANGED' });
      if (
        await repository.findOne({
          where: { accountId: account.id, status: In(['creating', 'unknown']) },
        })
      ) {
        throw new ConflictException({
          code: 'GOOGLE_ADS_CAMPAIGN_PENDING',
          message:
            'Resolve the pending campaign request before creating another',
        });
      }
      await this.entitlement.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
        manager,
      );
      const row = await repository.save(
        repository.create({
          workspaceId,
          userId,
          accountId: account.id,
          requestId: input.requestId,
          requestHash: campaignRequestHash(input),
          name: input.name.trim(),
          dailyBudgetMicros: input.dailyBudgetMicros,
          customerId: account.externalAccountId,
          currency: context.currency,
          status: 'creating',
          campaignId: null,
          budgetResourceName: null,
          searchAd:
            input.searchAd === undefined
              ? null
              : normalizeSearchAd(input.searchAd),
          adGroupId: null,
          adResourceName: null,
          keywordResourceNames: [],
          errorCode: 'GOOGLE_ADS_CAMPAIGN_PENDING',
        }),
      );
      return { row, reserved: true };
    });
    let row = reservation.row;
    if (!reservation.reserved) return campaignCreationResponse(row);
    // Reservation is durable before the external write. Never retry a write with an uncertain outcome.
    let result: Awaited<ReturnType<GoogleAdsCampaignProviderService['create']>>;
    try {
      result = await this.provider.create(context, row);
    } catch (error) {
      const definite =
        error instanceof GoogleAdsHttpError &&
        [400, 401, 403, 404, 422, 429].includes(error.status);
      row = {
        ...row,
        status: definite ? 'failed' : 'unknown',
        errorCode: definite
          ? this.providerErrorCode(error)
          : 'GOOGLE_ADS_CAMPAIGN_RESULT_UNKNOWN',
      };
      return this.persist(row);
    }
    return this.persist({
      ...row,
      ...result,
      status: 'created',
      errorCode: null,
    });
  }

  private async persist(row: GoogleAdsCampaignCreation) {
    try {
      const result = await this.journal.update(
        { id: row.id, workspaceId: row.workspaceId },
        {
          status: row.status,
          campaignId: row.campaignId,
          budgetResourceName: row.budgetResourceName,
          adGroupId: row.adGroupId,
          adResourceName: row.adResourceName,
          keywordResourceNames: row.keywordResourceNames,
          errorCode: row.errorCode,
        },
      );
      if (result.affected !== 1)
        throw new Error('Campaign journal unavailable');
      return campaignCreationResponse(
        await this.journal.findOneOrFail({
          where: { id: row.id, workspaceId: row.workspaceId },
        }),
      );
    } catch {
      return campaignCreationResponse({
        ...row,
        status: 'unknown',
        errorCode: 'GOOGLE_ADS_CAMPAIGN_RESULT_UNKNOWN',
      });
    }
  }

  private async replay(
    repository: Repository<GoogleAdsCampaignCreation>,
    workspaceId: string,
    input: CreateGoogleAdsCampaignDto,
  ) {
    const existing = await repository.findOne({
      where: { workspaceId, requestId: input.requestId },
      select: { id: true, requestHash: true },
    });
    if (!existing) return null;
    if (existing.requestHash !== campaignRequestHash(input))
      throw new ConflictException({
        code: 'GOOGLE_ADS_CAMPAIGN_REQUEST_CONFLICT',
        message: 'Request ID already used with different campaign details',
      });
    return repository.findOneOrFail({
      where: { id: existing.id, workspaceId },
    });
  }

  private accountWhere(workspaceId: string, id: string) {
    return {
      id,
      workspaceId,
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
    };
  }
  private providerErrorCode(error: GoogleAdsHttpError) {
    return error.status === 401
      ? 'GOOGLE_ADS_REAUTH_REQUIRED'
      : error.status === 403
      ? 'GOOGLE_ADS_PERMISSION_DENIED'
      : error.status === 429
      ? 'GOOGLE_ADS_RATE_LIMITED'
      : 'GOOGLE_ADS_CAMPAIGN_REJECTED';
  }
  private preflightError(error: unknown) {
    if (error instanceof GoogleAdsHttpError) {
      const body = {
        code: this.providerErrorCode(error),
        message: 'Google Ads account verification failed',
      };
      return error.status === 401
        ? new UnauthorizedException(body)
        : new BadGatewayException(body);
    }
    return error instanceof HttpException
      ? error
      : new BadGatewayException({ code: 'GOOGLE_ADS_UPSTREAM_UNAVAILABLE' });
  }
}
