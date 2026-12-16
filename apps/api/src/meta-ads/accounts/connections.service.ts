import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { EntitlementService } from '../../billing/entitlement.service';
import {
  AdAccount,
  AdPlatformConnection,
} from '../../database/entities/advertising.entity';
import {
  AdAccountStatus,
  AdPlatform,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../../database/entities/enums';
import { Workspace } from '../../database/entities/workspace.entity';
import { MetaAdsGraphService } from '../client/graph.service';
import { MetaAdsOAuthService } from '../auth/oauth.service';
import { RegisterMetaAdsAccountDto } from '../meta-ads.dto';

@Injectable()
export class MetaAdsConnectionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly entitlement: EntitlementService,
    private readonly graph: MetaAdsGraphService,
    private readonly oauth: MetaAdsOAuthService,
    @InjectRepository(AdPlatformConnection)
    private readonly connections: Repository<AdPlatformConnection>,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
  ) {}

  async listConnections(workspaceId: string) {
    const rows = await this.connections.find({
      where: { workspaceId, platform: AdPlatform.META_ADS },
      order: { createdAt: 'DESC' },
    });
    return rows.map((row) => ({
      id: row.id,
      platform: row.platform,
      status: row.status,
      tokenExpiresAt: row.tokenExpiresAt,
      lastErrorCode: row.lastErrorCode,
      createdAt: row.createdAt,
    }));
  }

  listAccessibleAccounts(workspaceId: string, connectionId: string) {
    return this.oauth.withAccessToken(workspaceId, connectionId, (token) =>
      this.graph.listAccounts(token),
    );
  }

  async listRegisteredAccounts(workspaceId: string) {
    const rows = await this.accounts.find({
      where: { workspaceId, platform: AdPlatform.META_ADS },
      order: { createdAt: 'ASC' },
    });
    return rows.map((row) => this.accountResponse(row));
  }

  async register(workspaceId: string, input: RegisterMetaAdsAccountDto) {
    const account = await this.oauth.withAccessToken(
      workspaceId,
      input.connectionId,
      (token) => this.graph.getAccount(token, input.externalAccountId),
    );
    if (account.externalAccountId !== input.externalAccountId)
      throw new NotFoundException('Meta account not found');
    return this.dataSource.transaction(async (manager) => {
      const workspace = await manager.findOne(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!workspace) throw new NotFoundException('Workspace not found');
      const connection = await manager.findOne(AdPlatformConnection, {
        where: {
          id: input.connectionId,
          workspaceId,
          platform: AdPlatform.META_ADS,
          status: AdPlatformConnectionStatus.ACTIVE,
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!connection) throw new NotFoundException('Meta connection not found');
      const existing = await manager.findOne(AdAccount, {
        where: {
          workspaceId,
          platform: AdPlatform.META_ADS,
          externalAccountId: account.externalAccountId,
        },
      });
      if (!existing || existing.status === AdAccountStatus.DISCONNECTED) {
        await this.entitlement.assertCanConsume(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          1,
          manager,
        );
      } else {
        await this.entitlement.check(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          0,
          manager,
        );
      }
      const row =
        existing ??
        manager.create(AdAccount, {
          workspaceId,
          platform: AdPlatform.META_ADS,
          externalAccountId: account.externalAccountId,
        });
      Object.assign(row, {
        connectionId: connection.id,
        name: account.name.slice(0, 160),
        currency: account.currency,
        timezone: account.timezone,
        status: AdAccountStatus.ACTIVE,
      });
      return this.accountResponse(await manager.save(row));
    });
  }

  private accountResponse(row: AdAccount) {
    return {
      id: row.id,
      connectionId: row.connectionId,
      platform: row.platform,
      externalAccountId: row.externalAccountId,
      name: row.name,
      currency: row.currency,
      timezone: row.timezone,
      status: row.status,
    };
  }
}
