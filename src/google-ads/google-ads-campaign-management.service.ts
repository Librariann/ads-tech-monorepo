import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import {
  DataSource,
  FindOptionsWhere,
  In,
  IsNull,
  Not,
  Repository,
} from 'typeorm';
import { AdAccount } from '../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  EntitlementResource,
} from '../database/entities/enums';
import { GoogleAdsCampaignCreation } from '../database/entities/google-ads-campaign-creation.entity';
import { GoogleAdsCampaignUpdate } from '../database/entities/google-ads-campaign-update.entity';
import { GoogleAdsManagedAd } from '../database/entities/google-ads-managed-ad.entity';
import { Workspace } from '../database/entities/workspace.entity';
import { EntitlementService } from '../billing/entitlement.service';
import { UpdateGoogleAdsCampaignDto } from './dto/update-google-ads-campaign.dto';
import {
  CampaignAdTarget,
  GoogleAdsCampaignProviderService,
} from './google-ads-campaign-provider.service';
import {
  campaignSnapshotVersion,
  GoogleAdsCampaignEditProviderService,
  pausedForEditing,
  removedKeywords,
} from './google-ads-campaign-edit-provider.service';
import { normalizeSearchAd } from './google-ads-search-ad-input';
import { GoogleAdsHttpError } from './google-ads-http.service';

type ManagedAdRow = GoogleAdsCampaignCreation | GoogleAdsManagedAd;
type ManagedBinding =
  | { kind: 'creation'; row: GoogleAdsCampaignCreation }
  | { kind: 'external'; row: GoogleAdsManagedAd };

const managedCampaign = (row: ManagedAdRow) => ({
  creationRequestId: row.requestId,
  accountId: row.accountId,
  customerId: row.customerId,
  campaignId: row.campaignId,
  name: row.name,
  adGroupId: row.adGroupId,
  currency: row.currency,
});
const groupKey = (row: ManagedAdRow) =>
  `${row.workspaceId}:${row.customerId}:${row.adGroupId}`;
const target = (row: ManagedAdRow): CampaignAdTarget => ({
  campaignId: row.campaignId,
  adGroupId: row.adGroupId,
  adResourceName: row.adResourceName,
  // Management reads the complete live group, not the creation-time keywords.
  keywordResourceNames: [],
});

export const updateResponse = (row: GoogleAdsCampaignUpdate) => ({
  requestId: row.requestId,
  creationRequestId: row.creationRequestId,
  status: row.status,
  errorCode: row.errorCode,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});
export const updateHash = (
  creationRequestId: string,
  input: UpdateGoogleAdsCampaignDto,
) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        creationRequestId,
        version: input.version,
        searchAd: normalizeSearchAd(input.searchAd),
        keywordRemovalConsent: input.keywordRemovalConsent,
      }),
    )
    .digest('hex');

@Injectable()
export class GoogleAdsCampaignManagementService {
  constructor(
    private readonly source: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly provider: GoogleAdsCampaignProviderService,
    private readonly editor: GoogleAdsCampaignEditProviderService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
    @InjectRepository(GoogleAdsCampaignCreation)
    private readonly creations: Repository<GoogleAdsCampaignCreation>,
    @InjectRepository(GoogleAdsCampaignUpdate)
    private readonly updates: Repository<GoogleAdsCampaignUpdate>,
    @InjectRepository(GoogleAdsManagedAd)
    private readonly managedAds: Repository<GoogleAdsManagedAd>,
  ) {}

  // Internal discovery contract: the caller must validate the live hierarchy first.
  async registerExternal(
    workspaceId: string,
    account: AdAccount,
    campaignId: string,
    name: string,
    adGroupId: string,
    adResourceName: string,
  ) {
    if (
      account.workspaceId !== workspaceId ||
      account.platform !== AdPlatform.GOOGLE_ADS ||
      account.status !== AdAccountStatus.ACTIVE
    )
      throw new NotFoundException('Registered account not found');
    if (
      !/^\d{10}$/.test(account.externalAccountId) ||
      !/^[1-9]\d{0,31}$/.test(campaignId) ||
      !/^[1-9]\d{0,31}$/.test(adGroupId) ||
      !new RegExp(
        `^customers/${account.externalAccountId}/adGroupAds/${adGroupId}~[1-9]\\d{0,31}$`,
      ).test(adResourceName)
    )
      throw new BadRequestException({ code: 'GOOGLE_ADS_SEARCH_AD_INVALID' });
    return this.source.transaction(async (manager) => {
      await manager.findOneOrFail(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      const current = await manager.findOne(AdAccount, {
        where: {
          id: account.id,
          workspaceId,
          platform: AdPlatform.GOOGLE_ADS,
          status: AdAccountStatus.ACTIVE,
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !current ||
        current.externalAccountId !== account.externalAccountId ||
        current.connectionId !== account.connectionId ||
        current.loginCustomerId !== account.loginCustomerId
      )
        throw new NotFoundException('Registered account not found');
      const identity = {
        workspaceId,
        accountId: current.id,
        customerId: current.externalAccountId,
        campaignId,
        adGroupId,
        adResourceName,
      };
      const creation = await manager.findOne(GoogleAdsCampaignCreation, {
        where: { ...identity, status: 'created', searchAd: Not(IsNull()) },
      });
      if (creation) return managedCampaign(creation);
      const repo = manager.getRepository(GoogleAdsManagedAd);
      const existing = await repo.findOne({
        where: { workspaceId, accountId: current.id, adResourceName },
      });
      if (existing) {
        if (
          existing.customerId !== identity.customerId ||
          existing.campaignId !== campaignId ||
          existing.adGroupId !== adGroupId
        )
          throw new ConflictException({
            code: 'GOOGLE_ADS_AD_UPDATE_CONFLICT',
          });
        return managedCampaign(existing);
      }
      return managedCampaign(
        await repo.save(
          repo.create({
            ...identity,
            name,
            currency: current.currency,
            requestId: randomUUID(),
            managementRevision: 0,
          }),
        ),
      );
    });
  }

  async list(workspaceId: string) {
    const rows = await this.creations.find({
      where: {
        workspaceId,
        status: 'created',
        searchAd: Not(IsNull()),
        account: {
          workspaceId,
          status: AdAccountStatus.ACTIVE,
          platform: AdPlatform.GOOGLE_ADS,
        },
      },
      order: { id: 'DESC' },
    });
    const external = await this.managedAds.find({
      where: {
        workspaceId,
        account: {
          workspaceId,
          status: AdAccountStatus.ACTIVE,
          platform: AdPlatform.GOOGLE_ADS,
        },
      },
      order: { id: 'DESC' },
    });
    return {
      items: [...rows, ...external].map(managedCampaign),
    };
  }

  async get(workspaceId: string, creationRequestId: string) {
    const binding = await this.binding(workspaceId, creationRequestId);
    const { row } = binding;
    const { details } = await this.read(row);
    const pending = await this.updates.findOne({
      where: this.pendingWhere(row),
    });
    const ownPending =
      pending &&
      (binding.kind === 'creation'
        ? pending.creationId === row.id
        : pending.managedAdId === row.id);
    const readonlyReason =
      pending && !ownPending
        ? '같은 광고그룹의 다른 광고 수정이 처리 중입니다. 잠시 후 다시 조회해 주세요.'
        : details.readonlyReason;
    return {
      creationRequestId,
      accountId: row.accountId,
      campaignId: row.campaignId,
      name: row.name,
      currency: row.currency,
      version: campaignSnapshotVersion(details, row.managementRevision ?? 0),
      details,
      canEdit: !pending && !readonlyReason && pausedForEditing(details),
      ...(readonlyReason ? { readonlyReason } : {}),
      pendingUpdate: ownPending
        ? {
            requestId: pending.requestId,
            status: pending.status,
            errorCode: pending.errorCode,
          }
        : null,
    };
  }
  async getUpdate(workspaceId: string, requestId: string) {
    const row = await this.updates.findOne({
      where: { workspaceId, requestId },
    });
    if (!row) throw new NotFoundException('Update request not found');
    return updateResponse(row);
  }

  async update(
    workspaceId: string,
    userId: string,
    creationRequestId: string,
    input: UpdateGoogleAdsCampaignDto,
  ) {
    this.provider.assertEnabled();
    const searchAd = normalizeSearchAd(input.searchAd);
    if (!searchAd)
      throw new BadRequestException({ code: 'GOOGLE_ADS_SEARCH_AD_INVALID' });
    const replay = await this.replay(
      this.updates,
      workspaceId,
      creationRequestId,
      input,
    );
    if (replay) return updateResponse(replay);
    const binding = await this.binding(workspaceId, creationRequestId);
    let before: Awaited<ReturnType<GoogleAdsCampaignManagementService['read']>>;
    try {
      await this.entitlement.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
      );
      before = await this.read(binding.row, true);
      this.assertVersion(binding.row, before.details, input);
    } catch (error) {
      const concurrentReplay = await this.replay(
        this.updates,
        workspaceId,
        creationRequestId,
        input,
      );
      if (concurrentReplay) return updateResponse(concurrentReplay);
      throw error;
    }
    const reservation = await this.source.transaction(async (manager) => {
      await manager.findOneOrFail(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      const repo = manager.getRepository(GoogleAdsCampaignUpdate);
      const replay = await this.replay(
        repo,
        workspaceId,
        creationRequestId,
        input,
      );
      if (replay) return { row: replay, reserved: false };
      const options = {
        where: { id: binding.row.id, workspaceId },
        lock: { mode: 'pessimistic_write' as const },
      };
      const current =
        binding.kind === 'creation'
          ? await manager.findOneOrFail(GoogleAdsCampaignCreation, options)
          : await manager.findOneOrFail(GoogleAdsManagedAd, options);
      const bound = binding.row;
      if (
        (current.managementRevision ?? 0) !== (bound.managementRevision ?? 0) ||
        current.accountId !== bound.accountId ||
        current.customerId !== bound.customerId ||
        current.adResourceName !== bound.adResourceName ||
        current.campaignId !== bound.campaignId ||
        current.adGroupId !== bound.adGroupId
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_AD_UPDATE_CONFLICT' });
      const account = await manager.findOne(AdAccount, {
        where: {
          id: bound.accountId,
          workspaceId,
          platform: AdPlatform.GOOGLE_ADS,
          status: AdAccountStatus.ACTIVE,
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        !account ||
        account.connectionId !== before.context.account.connectionId ||
        account.loginCustomerId !== before.context.account.loginCustomerId ||
        account.externalAccountId !== bound.customerId
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_ACCOUNT_CHANGED' });
      if (
        await repo.findOne({
          where: this.pendingWhere(bound),
        })
      )
        throw new ConflictException({ code: 'GOOGLE_ADS_AD_UPDATE_PENDING' });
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
          creationId: binding.kind === 'creation' ? bound.id : null,
          managedAdId: binding.kind === 'external' ? bound.id : null,
          groupKey: groupKey(bound),
          creationRequestId,
          requestId: input.requestId,
          requestHash: updateHash(creationRequestId, input),
          baseVersion: input.version,
          searchAd,
          keywordRemovalConsent: input.keywordRemovalConsent,
          status: 'applying',
          errorCode: 'GOOGLE_ADS_AD_UPDATE_PENDING',
        }),
      );
      return { row, reserved: true };
    });
    const row = reservation.row;
    if (!reservation.reserved) return updateResponse(row);
    let result: { keywordResourceNames: string[] };
    let writing = false;
    try {
      const fresh = await this.read(binding.row, true);
      this.assertVersion(binding.row, fresh.details, input);
      writing = true;
      result = await this.editor.apply(
        fresh.context,
        target(binding.row),
        fresh.details,
        searchAd,
        input.keywordRemovalConsent,
      );
    } catch (error) {
      const definite =
        !writing ||
        error instanceof ConflictException ||
        (error instanceof GoogleAdsHttpError &&
          [400, 401, 403, 404, 422, 429].includes(error.status));
      const code = definite
        ? this.errorCode(error)
        : 'GOOGLE_ADS_AD_UPDATE_UNKNOWN';
      return this.fail(row, definite ? 'failed' : 'unknown', code);
    }
    try {
      return await this.source.transaction(async (manager) => {
        const criteria = {
          id: binding.row.id,
          workspaceId,
          managementRevision: binding.row.managementRevision ?? 0,
        };
        const revision = (binding.row.managementRevision ?? 0) + 1;
        const updated =
          binding.kind === 'creation'
            ? await manager.update(GoogleAdsCampaignCreation, criteria, {
                currentKeywordResourceNames: result.keywordResourceNames,
                managementRevision: revision,
              })
            : await manager.update(GoogleAdsManagedAd, criteria, {
                managementRevision: revision,
              });
        if (updated.affected !== 1) throw new Error('Binding revision changed');
        await manager.update(
          GoogleAdsCampaignUpdate,
          { id: row.id, workspaceId },
          { status: 'applied', errorCode: null },
        );
        return updateResponse(
          await manager.findOneOrFail(GoogleAdsCampaignUpdate, {
            where: { id: row.id, workspaceId },
          }),
        );
      });
    } catch {
      return this.fail(row, 'unknown', 'GOOGLE_ADS_AD_UPDATE_UNKNOWN');
    }
  }

  private pendingWhere(
    row: ManagedAdRow,
  ): FindOptionsWhere<GoogleAdsCampaignUpdate>[] {
    const pending = {
      workspaceId: row.workspaceId,
      status: In(['applying', 'unknown']),
    };
    return [
      { ...pending, groupKey: groupKey(row) },
      // Local schema synchronization may precede the migration's backfill.
      {
        ...pending,
        groupKey: IsNull(),
        creation: {
          workspaceId: row.workspaceId,
          customerId: row.customerId,
          adGroupId: row.adGroupId,
        },
      },
    ];
  }

  private async binding(
    workspaceId: string,
    requestId: string,
  ): Promise<ManagedBinding> {
    const row = await this.creations.findOne({
      where: {
        workspaceId,
        requestId,
        status: 'created',
        searchAd: Not(IsNull()),
      },
    });
    if (row) return { kind: 'creation', row };
    const external = await this.managedAds.findOne({
      where: { workspaceId, requestId },
    });
    if (!external) throw new NotFoundException('Managed campaign not found');
    return { kind: 'external', row: external };
  }
  private async read(row: ManagedAdRow, forUpdate = false) {
    const account = await this.accounts.findOne({
      where: {
        id: row.accountId,
        workspaceId: row.workspaceId,
        platform: AdPlatform.GOOGLE_ADS,
        status: AdAccountStatus.ACTIVE,
      },
    });
    if (!account || account.externalAccountId !== row.customerId)
      throw new NotFoundException('Registered account not found');
    try {
      const context = forUpdate
        ? await this.provider.prepare(account)
        : await this.provider.prepareRead(account);
      const details = await this.provider.details(context, target(row));
      return { context, details };
    } catch (error) {
      throw new BadGatewayException({ code: this.errorCode(error) });
    }
  }
  private assertVersion(
    binding: ManagedAdRow,
    details: Awaited<ReturnType<GoogleAdsCampaignProviderService['details']>>,
    input: UpdateGoogleAdsCampaignDto,
  ) {
    if (details.readonlyReason)
      throw new ConflictException({ code: 'GOOGLE_ADS_AD_FORMAT_UNSUPPORTED' });
    if (!pausedForEditing(details))
      throw new ConflictException({ code: 'GOOGLE_ADS_PAUSED_REQUIRED' });
    if (
      campaignSnapshotVersion(details, binding.managementRevision ?? 0) !==
      input.version
    )
      throw new ConflictException({ code: 'GOOGLE_ADS_AD_UPDATE_CONFLICT' });
    if (
      removedKeywords(details, input.searchAd).length &&
      !input.keywordRemovalConsent
    )
      throw new ConflictException({
        code: 'GOOGLE_ADS_KEYWORD_REMOVAL_CONSENT_REQUIRED',
      });
  }
  private async replay(
    repo: Repository<GoogleAdsCampaignUpdate>,
    workspaceId: string,
    creationRequestId: string,
    input: UpdateGoogleAdsCampaignDto,
  ) {
    const row = await repo.findOne({
      where: { workspaceId, requestId: input.requestId },
      select: { id: true, requestHash: true },
    });
    if (!row) return null;
    if (row.requestHash !== updateHash(creationRequestId, input))
      throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT' });
    return repo.findOneOrFail({ where: { id: row.id, workspaceId } });
  }
  private async fail(
    row: GoogleAdsCampaignUpdate,
    status: 'failed' | 'unknown',
    errorCode: string,
  ) {
    try {
      await this.updates.update(
        { id: row.id, workspaceId: row.workspaceId },
        { status, errorCode },
      );
      return updateResponse(
        await this.updates.findOneOrFail({
          where: { id: row.id, workspaceId: row.workspaceId },
        }),
      );
    } catch {
      return updateResponse({
        ...row,
        status: 'unknown',
        errorCode: 'GOOGLE_ADS_AD_UPDATE_UNKNOWN',
      });
    }
  }
  private errorCode(error: unknown) {
    if (error instanceof GoogleAdsHttpError)
      return error.status === 401
        ? 'GOOGLE_ADS_REAUTH_REQUIRED'
        : error.status === 403
        ? 'GOOGLE_ADS_PERMISSION_DENIED'
        : error.status === 429
        ? 'GOOGLE_ADS_RATE_LIMITED'
        : 'GOOGLE_ADS_AD_UPDATE_REJECTED';
    if (error instanceof HttpException) {
      const body = error.getResponse();
      const code =
        typeof body === 'object' && 'code' in body ? String(body.code) : '';
      if (/^(GOOGLE_ADS_|TEST_CAMPAIGNS_)[A-Z_]+$/.test(code)) return code;
    }
    return 'GOOGLE_ADS_SEARCH_AD_DETAILS_UNAVAILABLE';
  }
}
