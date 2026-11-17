import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { DataSource, EntityManager, In, LessThan, Repository } from 'typeorm';
import { EntitlementService } from '../billing/entitlement.service';
import {
  AdAccount,
  AdPlatformConnection,
} from '../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../database/entities/enums';
import { NaverAdsOperation } from '../database/entities/naver-ads-operation.entity';
import {
  Workspace,
  WorkspaceMember,
} from '../database/entities/workspace.entity';
import {
  NaverAdsCredentials,
  NaverAdsCredentialsService,
} from './naver-ads-credentials.service';
import {
  NaverAdsManagementApiService,
  NaverManagementApiError,
} from './naver-ads-management-api.service';
import {
  naverManagementInput,
  NaverManagementOperationDto,
} from './naver-ads-management.dto';

const unresolved = In(['pending', 'unknown']);
const publicResult = (
  row: NaverAdsOperation,
): Record<string, string> | null => {
  if (!row.result) return null;
  const result: Record<string, string> = {};
  for (const [kind, idKey] of [
    ['campaign', 'campaignId'],
    ['adgroup', 'adgroupId'],
    ['keyword', 'keywordId'],
  ]) {
    const resource = row.result[kind] as Record<string, unknown> | undefined;
    if (!resource || typeof resource !== 'object') continue;
    if (
      typeof resource.id === 'string' &&
      /^[A-Za-z0-9_-]{1,100}$/.test(resource.id)
    )
      result[idKey] = resource.id;
    for (const key of ['campaignId', 'adgroupId'])
      if (
        typeof resource[key] === 'string' &&
        /^[A-Za-z0-9_-]{1,100}$/.test(resource[key] as string)
      )
        result[key] = resource[key] as string;
  }
  return result;
};
const response = (row: NaverAdsOperation) => ({
  requestId: row.requestId,
  accountId: row.accountId,
  action: row.action,
  status: row.status,
  result: publicResult(row),
  errorCode: row.errorCode,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

@Injectable()
export class NaverAdsManagementService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly vault: NaverAdsCredentialsService,
    private readonly api: NaverAdsManagementApiService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
    @InjectRepository(AdPlatformConnection)
    private readonly connections: Repository<AdPlatformConnection>,
    @InjectRepository(NaverAdsOperation)
    private readonly operations: Repository<NaverAdsOperation>,
  ) {}

  campaigns(workspaceId: string, accountId: string) {
    return this.read(workspaceId, accountId, (credentials) =>
      this.api.campaigns(credentials),
    );
  }
  channels(workspaceId: string, accountId: string) {
    return this.read(workspaceId, accountId, (credentials) =>
      this.api.channels(credentials),
    );
  }
  adgroups(workspaceId: string, accountId: string, campaignId: string) {
    return this.read(workspaceId, accountId, async (credentials) => {
      await this.api.campaign(credentials, campaignId);
      return this.api.adgroups(credentials, campaignId);
    });
  }
  keywords(
    workspaceId: string,
    accountId: string,
    campaignId: string,
    adgroupId: string,
  ) {
    return this.read(workspaceId, accountId, async (credentials) => {
      await this.api.campaign(credentials, campaignId);
      const group = await this.api.adgroup(credentials, adgroupId);
      if (group.campaignId !== campaignId)
        throw new NotFoundException('Naver adgroup not found');
      return this.api.keywords(credentials, adgroupId);
    });
  }

  async getOperation(workspaceId: string, requestId: string) {
    const row = await this.operations.findOne({
      where: { workspaceId, requestId },
    });
    if (!row) throw new NotFoundException('Naver operation not found');
    return response(await this.expire(row));
  }
  async pending(workspaceId: string, accountId: string) {
    await this.account(workspaceId, accountId);
    const row = await this.operations.findOne({
      where: { workspaceId, accountId, status: unresolved },
    });
    return row ? response(await this.expire(row)) : null;
  }

  async execute(
    workspaceId: string,
    userId: string,
    raw: NaverManagementOperationDto,
  ) {
    const input = naverManagementInput(raw);
    const claim = await this.dataSource.transaction(async (manager) => {
      const workspace = await manager.findOne(Workspace, {
        where: { id: workspaceId, status: WorkspaceStatus.ACTIVE },
        lock: { mode: 'pessimistic_write' },
      });
      if (!workspace) throw new NotFoundException('Workspace not found');
      const member = await manager.findOne(WorkspaceMember, {
        where: { workspaceId, userId, status: WorkspaceMemberStatus.ACTIVE },
        lock: { mode: 'pessimistic_read' },
      });
      if (
        !member ||
        ![WorkspaceRole.OWNER, WorkspaceRole.ADMIN].includes(member.role)
      )
        throw new ForbiddenException('Workspace management access required');
      const account = await this.account(
        workspaceId,
        input.accountId,
        manager,
        true,
      );
      const requestHash = createHash('sha256')
        .update(
          JSON.stringify({
            userId,
            customerId: account.externalAccountId,
            ...input,
          }),
        )
        .digest('hex');
      const existing = await manager.findOne(NaverAdsOperation, {
        where: { workspaceId, requestId: input.requestId },
      });
      if (existing) {
        if (
          existing.requestHash !== requestHash ||
          existing.accountId !== account.id ||
          existing.userId !== userId
        )
          this.conflict();
        return { row: existing, credentials: null };
      }
      if (
        await manager.findOne(NaverAdsOperation, {
          where: { accountId: account.id, status: unresolved },
        })
      )
        this.conflict();
      const row = manager.create(NaverAdsOperation, {
        workspaceId,
        accountId: account.id,
        userId,
        requestId: input.requestId,
        requestHash,
        action: input.action,
        status: 'pending',
        result: null,
        errorCode: null,
      });
      let credentials: NaverAdsCredentials | null = null;
      try {
        await this.entitlement.check(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          0,
          manager,
        );
        credentials = await this.credentials(account, manager, true);
      } catch (error) {
        const failure =
          error instanceof HttpException ? error.getResponse() : null;
        const code =
          failure && typeof failure === 'object' && 'code' in failure
            ? (failure as { code: unknown }).code
            : null;
        if (
          typeof code !== 'string' ||
          ![
            'ACTIVE_SUBSCRIPTION_REQUIRED',
            'NAVER_ADS_AUTH_FAILED',
            'NAVER_ADS_NOT_CONFIGURED',
          ].includes(code)
        )
          throw error;
        // These checks precede every external write. Persist a definite failure so a client can safely acknowledge it.
        row.status = 'failed';
        row.errorCode = code;
      }
      return { row: await manager.save(row), credentials };
    });
    if (!claim.credentials) return response(await this.expire(claim.row));
    let status: NaverAdsOperation['status'] = 'unknown';
    let result: Record<string, unknown> | null = null;
    let errorCode: string | null = 'NAVER_ADS_OPERATION_UNKNOWN';
    try {
      result = await this.api.execute(
        claim.credentials,
        input.action,
        input.payload,
      );
      status = 'succeeded';
      errorCode = null;
    } catch (error) {
      if (error instanceof NaverManagementApiError && error.definite) {
        status = 'failed';
        errorCode = error.code;
      }
      // Unknown outcomes are never retried: a successful remote write may have lost its response.
    }
    try {
      await this.operations.update(
        { id: claim.row.id, status: In(['pending', 'unknown']) },
        { status, result, errorCode },
      );
      return await this.getOperation(workspaceId, input.requestId);
    } catch {
      // The pending row remains durable even if finalization fails. GET-only recovery must follow.
      throw new HttpException(
        {
          code: 'NAVER_ADS_OPERATION_UNKNOWN',
          message: 'Naver operation requires status verification',
        },
        503,
      );
    }
  }

  private async read<T>(
    workspaceId: string,
    accountId: string,
    work: (
      credentials: Awaited<
        ReturnType<NaverAdsManagementService['credentials']>
      >,
    ) => Promise<T>,
  ) {
    const account = await this.account(workspaceId, accountId);
    try {
      return await work(await this.credentials(account));
    } catch (error) {
      if (error instanceof NaverManagementApiError)
        throw new HttpException(
          { code: error.code, message: 'Naver management request failed' },
          error.code === 'NAVER_ADS_AUTH_FAILED' ? 400 : 502,
        );
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        {
          code: 'NAVER_ADS_UNAVAILABLE',
          message: 'Naver management request failed',
        },
        502,
      );
    }
  }
  private async account(
    workspaceId: string,
    id: string,
    manager?: EntityManager,
    lock = false,
  ) {
    const repository = manager
      ? manager.getRepository(AdAccount)
      : this.accounts;
    const row = await repository.findOne({
      where: {
        id,
        workspaceId,
        platform: AdPlatform.NAVER_ADS,
        status: AdAccountStatus.ACTIVE,
      },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!row) throw new NotFoundException('Naver account not found');
    return row;
  }
  private async credentials(
    account: AdAccount,
    manager?: EntityManager,
    lock = false,
  ) {
    const repository = manager
      ? manager.getRepository(AdPlatformConnection)
      : this.connections;
    const builder = repository
      .createQueryBuilder('connection')
      .addSelect('connection.accessTokenCiphertext')
      .where('connection.id = :id', { id: account.connectionId })
      .andWhere('connection.workspaceId = :workspaceId', {
        workspaceId: account.workspaceId,
      })
      .andWhere('connection.platform = :platform', {
        platform: AdPlatform.NAVER_ADS,
      })
      .andWhere('connection.externalUserId = :customerId', {
        customerId: account.externalAccountId,
      })
      .andWhere('connection.status = :status', {
        status: AdPlatformConnectionStatus.ACTIVE,
      });
    if (lock) builder.setLock('pessimistic_read');
    const row = await builder.getOne();
    if (!row) throw new NotFoundException('Naver connection not found');
    try {
      return this.vault.decrypt(
        account.workspaceId,
        account.externalAccountId,
        row.accessTokenCiphertext,
      );
    } catch {
      throw new HttpException(
        {
          code: 'NAVER_ADS_AUTH_FAILED',
          message: 'Naver credentials require verification',
        },
        400,
      );
    }
  }
  private async expire(row: NaverAdsOperation) {
    if (
      row.status === 'pending' &&
      Date.now() - row.updatedAt.getTime() > 5 * 60_000
    ) {
      await this.operations.update(
        {
          id: row.id,
          status: 'pending',
          updatedAt: LessThan(new Date(Date.now() - 5 * 60_000)),
        },
        { status: 'unknown', errorCode: 'NAVER_ADS_OPERATION_UNKNOWN' },
      );
      return (
        (await this.operations.findOne({
          where: { id: row.id, workspaceId: row.workspaceId },
        })) ?? row
      );
    }
    return row;
  }
  private conflict(): never {
    throw new ConflictException({
      code: 'NAVER_ADS_OPERATION_CONFLICT',
      message: 'A conflicting or unresolved Naver operation exists',
    });
  }
}
