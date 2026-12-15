import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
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
import { GoogleAdsAdGroupCreation } from '../database/entities/google-ads-ad-group-creation.entity';
import { Workspace } from '../database/entities/workspace.entity';
import { CreateGoogleAdsAdGroupDto } from './dto/create-google-ads-ad-group.dto';
import { GoogleAdsAdGroupProviderService } from './google-ads-ad-group-provider.service';
import { GoogleAdsCampaignManagementService } from './google-ads-campaign-management.service';
import { GoogleAdsCampaignProviderService } from './google-ads-campaign-provider.service';
import { GoogleAdsHttpError } from './google-ads-http.service';
import { normalizeSearchAd } from './google-ads-search-ad-input';

export const adGroupCreationResponse = (row: GoogleAdsAdGroupCreation) => ({
  requestId: row.requestId,
  accountId: row.accountId,
  customerId: row.customerId,
  campaignId: row.campaignId,
  campaignName: row.campaignName,
  currency: row.currency,
  status: row.status,
  searchAd: row.searchAd,
  adGroupId: row.adGroupId,
  adResourceName: row.adResourceName,
  keywordResourceNames: row.keywordResourceNames,
  managementId: row.managementId,
  errorCode: row.errorCode,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});
export const adGroupRequestHash = (
  accountId: string,
  campaignId: string,
  input: CreateGoogleAdsAdGroupDto,
) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        accountId,
        campaignId,
        version: input.version,
        searchAd: normalizeSearchAd(input.searchAd),
      }),
    )
    .digest('hex');

@Injectable()
export class GoogleAdsAdGroupCreationService {
  constructor(
    private readonly source: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly campaigns: GoogleAdsCampaignProviderService,
    private readonly provider: GoogleAdsAdGroupProviderService,
    private readonly management: GoogleAdsCampaignManagementService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
    @InjectRepository(GoogleAdsAdGroupCreation)
    private readonly journal: Repository<GoogleAdsAdGroupCreation>,
  ) {}

  async prepare(workspaceId: string, accountId: string, campaignId: string) {
    this.ids(accountId, campaignId);
    const account = await this.account(workspaceId, accountId);
    try {
      const context = await this.campaigns.prepareRead(account);
      const snapshot = await this.provider.inspect(context, campaignId);
      return {
        accountId,
        customerId: account.externalAccountId,
        campaignId,
        campaignName: snapshot.name,
        currency: context.currency,
        version: snapshot.version,
      };
    } catch (error) {
      throw this.preflightError(error);
    }
  }

  async get(workspaceId: string, requestId: string) {
    const row = await this.journal.findOne({
      where: { workspaceId, requestId },
    });
    if (!row) throw new NotFoundException('Ad group request not found');
    return adGroupCreationResponse(row);
  }

  async create(
    workspaceId: string,
    userId: string,
    accountId: string,
    campaignId: string,
    input: CreateGoogleAdsAdGroupDto,
  ) {
    this.ids(accountId, campaignId);
    this.campaigns.assertEnabled();
    const searchAd = normalizeSearchAd(input.searchAd);
    if (!searchAd)
      throw new BadRequestException({ code: 'GOOGLE_ADS_SEARCH_AD_INVALID' });
    const replay = await this.replay(
      this.journal,
      workspaceId,
      accountId,
      campaignId,
      input,
    );
    if (replay) return adGroupCreationResponse(replay);
    const account = await this.account(workspaceId, accountId);
    let context: Awaited<
      ReturnType<GoogleAdsCampaignProviderService['prepare']>
    >;
    let snapshot: Awaited<
      ReturnType<GoogleAdsAdGroupProviderService['inspect']>
    >;
    try {
      if (
        await this.journal.findOne({
          where: { accountId, campaignId, status: In(['creating', 'unknown']) },
        })
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_AD_GROUP_PENDING' });
      await this.entitlement.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
      );
      context = await this.campaigns.prepare(account);
      snapshot = await this.provider.inspect(context, campaignId);
      if (snapshot.version !== input.version)
        throw new ConflictException({ code: 'GOOGLE_ADS_CAMPAIGN_CHANGED' });
    } catch (error) {
      const concurrent = await this.replay(
        this.journal,
        workspaceId,
        accountId,
        campaignId,
        input,
      );
      if (concurrent) return adGroupCreationResponse(concurrent);
      throw this.preflightError(error);
    }
    const reservation = await this.source.transaction(async (manager) => {
      await manager.findOneOrFail(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      const repo = manager.getRepository(GoogleAdsAdGroupCreation);
      const replay = await this.replay(
        repo,
        workspaceId,
        accountId,
        campaignId,
        input,
      );
      if (replay) return { row: replay, reserved: false };
      const current = await manager.findOne(AdAccount, {
        where: this.accountWhere(workspaceId, accountId),
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !current ||
        current.connectionId !== account.connectionId ||
        current.externalAccountId !== account.externalAccountId ||
        current.loginCustomerId !== account.loginCustomerId ||
        current.currency !== context.currency
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_ACCOUNT_CHANGED' });
      if (
        await repo.findOne({
          where: { accountId, campaignId, status: In(['creating', 'unknown']) },
        })
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_AD_GROUP_PENDING' });
      await this.entitlement.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
        manager,
      );
      const row = await repo.save(
        repo.create({
          workspaceId,
          userId,
          accountId,
          campaignId,
          customerId: account.externalAccountId,
          currency: context.currency,
          campaignName: snapshot.name,
          requestId: input.requestId,
          requestHash: adGroupRequestHash(accountId, campaignId, input),
          baseVersion: input.version,
          searchAd,
          status: 'creating',
          adGroupId: null,
          adResourceName: null,
          keywordResourceNames: [],
          managementId: null,
          errorCode: 'GOOGLE_ADS_AD_GROUP_PENDING',
        }),
      );
      return { row, reserved: true };
    });
    const row = reservation.row;
    if (!reservation.reserved) return adGroupCreationResponse(row);
    let result: {
      adGroupId: string;
      adResourceName: string;
      keywordResourceNames: string[];
    };
    try {
      const freshAccount = await this.account(workspaceId, accountId);
      if (
        freshAccount.connectionId !== account.connectionId ||
        freshAccount.externalAccountId !== account.externalAccountId ||
        freshAccount.loginCustomerId !== account.loginCustomerId ||
        freshAccount.currency !== account.currency
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_ACCOUNT_CHANGED' });
      result = await this.provider.create(
        await this.campaigns.prepare(freshAccount),
        campaignId,
        searchAd,
        input.version,
      );
    } catch (error) {
      const definite =
        error instanceof ConflictException ||
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        (error instanceof GoogleAdsHttpError &&
          [400, 401, 403, 404, 422, 429].includes(error.status));
      return this.persist({
        ...row,
        status: definite ? 'failed' : 'unknown',
        errorCode: definite
          ? this.errorCode(error)
          : 'GOOGLE_ADS_AD_GROUP_RESULT_UNKNOWN',
      });
    }
    try {
      const binding = await this.management.registerExternal(
        workspaceId,
        account,
        campaignId,
        snapshot.name,
        result.adGroupId,
        result.adResourceName,
      );
      return await this.persist({
        ...row,
        ...result,
        managementId: binding.creationRequestId,
        status: 'created',
        errorCode: null,
      });
    } catch {
      return this.persist({
        ...row,
        ...result,
        status: 'unknown',
        errorCode: 'GOOGLE_ADS_AD_GROUP_RESULT_UNKNOWN',
      });
    }
  }

  private async persist(row: GoogleAdsAdGroupCreation) {
    try {
      const saved = await this.journal.update(
        { id: row.id, workspaceId: row.workspaceId },
        {
          status: row.status,
          adGroupId: row.adGroupId,
          adResourceName: row.adResourceName,
          keywordResourceNames: row.keywordResourceNames,
          managementId: row.managementId,
          errorCode: row.errorCode,
        },
      );
      if (saved.affected !== 1) throw new Error('Journal unavailable');
      return adGroupCreationResponse(
        await this.journal.findOneOrFail({
          where: { id: row.id, workspaceId: row.workspaceId },
        }),
      );
    } catch {
      return adGroupCreationResponse({
        ...row,
        status: 'unknown',
        errorCode: 'GOOGLE_ADS_AD_GROUP_RESULT_UNKNOWN',
      });
    }
  }
  private async replay(
    repo: Repository<GoogleAdsAdGroupCreation>,
    workspaceId: string,
    accountId: string,
    campaignId: string,
    input: CreateGoogleAdsAdGroupDto,
  ) {
    const row = await repo.findOne({
      where: { workspaceId, requestId: input.requestId },
      select: { id: true, requestHash: true },
    });
    if (!row) return null;
    if (row.requestHash !== adGroupRequestHash(accountId, campaignId, input))
      throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT' });
    return repo.findOneOrFail({ where: { id: row.id, workspaceId } });
  }
  private ids(accountId: string, campaignId: string) {
    if (
      ![accountId, campaignId].every((id) =>
        /^[1-9]\d{0,18}$(?![\s\S])/.test(id),
      )
    )
      throw new BadRequestException();
  }
  private accountWhere(workspaceId: string, id: string) {
    return {
      id,
      workspaceId,
      platform: AdPlatform.GOOGLE_ADS,
      status: AdAccountStatus.ACTIVE,
    };
  }
  private async account(workspaceId: string, id: string) {
    const account = await this.accounts.findOne({
      where: this.accountWhere(workspaceId, id),
    });
    if (!account)
      throw new NotFoundException('Registered Google Ads account not found');
    return account;
  }
  private errorCode(error: unknown): string {
    if (error instanceof GoogleAdsHttpError)
      return error.status === 401
        ? 'GOOGLE_ADS_REAUTH_REQUIRED'
        : error.status === 403
        ? 'GOOGLE_ADS_PERMISSION_DENIED'
        : error.status === 429
        ? 'GOOGLE_ADS_RATE_LIMITED'
        : 'GOOGLE_ADS_AD_GROUP_REJECTED';
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (
        typeof body === 'object' &&
        'code' in body &&
        /^(GOOGLE_ADS_|TEST_CAMPAIGNS_)[A-Z_]+$/.test(String(body.code))
      )
        return String(body.code);
    }
    return 'GOOGLE_ADS_AD_GROUP_REJECTED';
  }
  private preflightError(error: unknown) {
    return error instanceof HttpException
      ? error
      : new BadGatewayException({
          code:
            error instanceof GoogleAdsHttpError
              ? this.errorCode(error)
              : 'GOOGLE_ADS_UPSTREAM_UNAVAILABLE',
        });
  }
}
