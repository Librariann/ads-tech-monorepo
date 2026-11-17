import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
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
} from '../database/entities/enums';
import { Workspace } from '../database/entities/workspace.entity';
import { NaverAdsApiService, naverAdsFailure } from './naver-ads-api.service';
import { NaverAdsCredentialsService } from './naver-ads-credentials.service';
import {
  NaverAdsReportQueryDto,
  RegisterNaverAdsAccountDto,
} from './naver-ads.dto';

export function naverReportPeriod(
  input: Pick<NaverAdsReportQueryDto, 'dateFrom' | 'dateTo'>,
  now = new Date(),
) {
  const today = new Date(now.getTime() + 9 * 3600_000)
    .toISOString()
    .slice(0, 10);
  const dateTo = input.dateTo ?? today;
  const dateFrom =
    input.dateFrom ??
    new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86400_000)
      .toISOString()
      .slice(0, 10);
  const valid = (date: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (
    !!input.dateFrom !== !!input.dateTo ||
    !valid(dateFrom) ||
    !valid(dateTo) ||
    dateFrom > dateTo ||
    dateTo > today ||
    Date.parse(dateTo) - Date.parse(dateFrom) > 30 * 86400_000
  )
    throw new BadRequestException(
      'Select a valid Naver reporting period of at most 31 days',
    );
  return { dateFrom, dateTo };
}

@Injectable()
export class NaverAdsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly api: NaverAdsApiService,
    private readonly credentials: NaverAdsCredentialsService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
    @InjectRepository(AdPlatformConnection)
    private readonly connections: Repository<AdPlatformConnection>,
  ) {}

  configuration() {
    return { configured: this.credentials.configured() };
  }

  async listAccounts(workspaceId: string) {
    const rows = await this.accounts.find({
      where: { workspaceId, platform: AdPlatform.NAVER_ADS },
      order: { createdAt: 'ASC' },
    });
    const connections = await this.connections.find({
      where: { workspaceId, platform: AdPlatform.NAVER_ADS },
    });
    return rows.map((row) =>
      this.accountResponse(
        row,
        connections.find((connection) => connection.id === row.connectionId)
          ?.status,
      ),
    );
  }

  async register(
    workspaceId: string,
    userId: string,
    input: RegisterNaverAdsAccountDto,
  ) {
    await this.entitlement.check(
      workspaceId,
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    const { customerId, apiKey, secretKey } = input;
    const name = input.name.trim();
    if (!name) throw new BadRequestException('Account name is required');
    const ciphertext = this.credentials.encrypt(workspaceId, {
      customerId,
      apiKey,
      secretKey,
    });
    // Authenticate even an empty account before storing anything; provider calls stay outside DB locks.
    await this.api.campaigns({ customerId, apiKey, secretKey });
    return this.dataSource.transaction(async (manager) => {
      const workspace = await manager.findOne(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!workspace) throw new NotFoundException('Workspace not found');
      const existing = await manager.findOne(AdAccount, {
        where: {
          workspaceId,
          platform: AdPlatform.NAVER_ADS,
          externalAccountId: customerId,
        },
      });
      if (!existing || existing.status === AdAccountStatus.DISCONNECTED)
        await this.entitlement.assertCanConsume(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          1,
          manager,
        );
      else
        await this.entitlement.check(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          0,
          manager,
        );
      let connection = existing
        ? await manager.findOne(AdPlatformConnection, {
            where: {
              id: existing.connectionId,
              workspaceId,
              platform: AdPlatform.NAVER_ADS,
              externalUserId: customerId,
            },
            lock: { mode: 'pessimistic_write' },
          })
        : null;
      if (existing && !connection)
        throw new NotFoundException('Naver connection not found');
      connection =
        connection ??
        manager.create(AdPlatformConnection, {
          workspaceId,
          platform: AdPlatform.NAVER_ADS,
          externalUserId: customerId,
          createdById: userId,
          scopes: [],
        });
      connection.accessTokenCiphertext = ciphertext;
      connection.status = AdPlatformConnectionStatus.ACTIVE;
      connection = await manager.save(connection);
      const account =
        existing ??
        manager.create(AdAccount, {
          workspaceId,
          platform: AdPlatform.NAVER_ADS,
          externalAccountId: customerId,
        });
      Object.assign(account, {
        connectionId: connection.id,
        name,
        currency: 'KRW',
        timezone: 'Asia/Seoul',
        status: AdAccountStatus.ACTIVE,
      });
      return this.accountResponse(
        await manager.save(account),
        connection.status,
      );
    });
  }

  async report(workspaceId: string, query: NaverAdsReportQueryDto) {
    const period = naverReportPeriod(query);
    const account = await this.accounts.findOne({
      where: {
        id: query.accountId,
        workspaceId,
        platform: AdPlatform.NAVER_ADS,
        status: AdAccountStatus.ACTIVE,
      },
    });
    if (!account) throw new NotFoundException('Naver account not found');
    const connection = await this.connections
      .createQueryBuilder('connection')
      .addSelect('connection.accessTokenCiphertext')
      .where('connection.id = :id', { id: account.connectionId })
      .andWhere('connection.workspaceId = :workspaceId', { workspaceId })
      .andWhere('connection.platform = :platform', {
        platform: AdPlatform.NAVER_ADS,
      })
      .andWhere('connection.externalUserId = :customerId', {
        customerId: account.externalAccountId,
      })
      .andWhere('connection.status = :status', {
        status: AdPlatformConnectionStatus.ACTIVE,
      })
      .getOne();
    if (!connection) throw new NotFoundException('Naver connection not found');
    let credentials;
    try {
      credentials = this.credentials.decrypt(
        workspaceId,
        account.externalAccountId,
        connection.accessTokenCiphertext,
      );
    } catch {
      throw naverAdsFailure('NAVER_ADS_AUTH_FAILED', 400);
    }
    const deadline = Date.now() + 30_000;
    const campaigns = await this.api.campaigns(credentials, deadline);
    const metrics = await this.api.metrics(
      credentials,
      campaigns.map((row) => row.id),
      period.dateFrom,
      period.dateTo,
      deadline,
    );
    const rows = campaigns.map((row) => ({
      ...row,
      ...(metrics.get(row.id) ?? {
        impressions: null,
        clicks: null,
        cost: null,
      }),
    }));
    const sum = (field: 'impressions' | 'clicks' | 'cost') =>
      rows.some((row) => row[field] === null)
        ? null
        : rows
            .reduce((total, row) => total + BigInt(row[field]), BigInt(0))
            .toString();
    return {
      account: {
        id: account.id,
        externalAccountId: account.externalAccountId,
        name: account.name,
        currency: account.currency,
        timezone: account.timezone,
      },
      period,
      campaigns: rows,
      totals: {
        impressions: sum('impressions'),
        clicks: sum('clicks'),
        cost: sum('cost'),
      },
      fetchedAt: new Date().toISOString(),
    };
  }

  private accountResponse(
    row: AdAccount,
    connectionStatus?: AdPlatformConnectionStatus,
  ) {
    return {
      id: row.id,
      connectionId: row.connectionId,
      platform: row.platform,
      externalAccountId: row.externalAccountId,
      name: row.name,
      currency: row.currency,
      timezone: row.timezone,
      status: row.status,
      connectionStatus: connectionStatus ?? 'disconnected',
    };
  }
}
