import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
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
import { GoogleAdsAccountCreation } from '../database/entities/google-ads-account-creation.entity';
import { EntitlementService } from '../billing/entitlement.service';
import { RegisterGoogleAdsAccountDto } from './dto/register-google-ads-account.dto';
import { GoogleAdsApiService } from './google-ads-api.service';
import { isConnectableGoogleAdsAccount } from './google-ads-account-policy';

@Injectable()
export class GoogleAdsConnectionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly entitlementService: EntitlementService,
    private readonly googleAdsApiService: GoogleAdsApiService,
    @InjectRepository(AdPlatformConnection)
    private readonly connectionsRepository: Repository<AdPlatformConnection>,
    @InjectRepository(AdAccount)
    private readonly adAccountsRepository: Repository<AdAccount>,
  ) {}

  async listConnections(workspaceId: string) {
    const connections = await this.connectionsRepository.find({
      where: { workspaceId, platform: AdPlatform.GOOGLE_ADS },
      order: { createdAt: 'DESC' },
    });

    return connections.map((connection) => ({
      id: connection.id,
      platform: connection.platform,
      status: connection.status,
      scopes: connection.scopes,
      tokenExpiresAt: connection.tokenExpiresAt,
      lastErrorCode: connection.lastErrorCode,
      createdById: connection.createdById,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    }));
  }

  listAccessibleAccounts(workspaceId: string, connectionId: string) {
    return this.googleAdsApiService.listAccessibleAccounts(
      workspaceId,
      connectionId,
    );
  }

  async registerAccount(
    workspaceId: string,
    registration: RegisterGoogleAdsAccountDto,
  ) {
    const accessibleAccounts =
      await this.googleAdsApiService.listAccessibleAccounts(
        workspaceId,
        registration.connectionId,
      );
    const candidates = accessibleAccounts.filter(
      (account) => account.customerId === registration.customerId,
    );
    const account = registration.loginCustomerId
      ? candidates.find(
          (candidate) =>
            candidate.loginCustomerId === registration.loginCustomerId,
        )
      : candidates.find((candidate) => !candidate.loginCustomerId) ||
        candidates[0];

    if (!account) {
      throw new NotFoundException('Google Ads account not found');
    }
    if (account.manager) {
      throw new BadRequestException(
        'Google Ads manager accounts cannot be registered as ad accounts',
      );
    }
    if (!isConnectableGoogleAdsAccount(account)) {
      throw new BadRequestException('Google Ads account is not enabled');
    }
    if (!account.currencyCode || !account.timeZone) {
      throw new BadGatewayException(
        'Google Ads account is missing currency or timezone',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const workspace = await manager.findOne(Workspace, {
        where: { id: workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!workspace) {
        throw new NotFoundException('Workspace not found');
      }

      const connection = await manager.findOne(AdPlatformConnection, {
        where: {
          id: registration.connectionId,
          workspaceId,
          platform: AdPlatform.GOOGLE_ADS,
          status: AdPlatformConnectionStatus.ACTIVE,
        },
      });
      if (!connection) {
        throw new NotFoundException('Google Ads connection not found');
      }

      const duplicate = await manager.findOne(AdAccount, {
        where: {
          workspaceId,
          platform: AdPlatform.GOOGLE_ADS,
          externalAccountId: account.customerId,
        },
      });
      if (duplicate) {
        const previousConnection =
          duplicate.connectionId !== connection.id
            ? await manager.findOne(AdPlatformConnection, {
                where: {
                  id: duplicate.connectionId,
                  workspaceId,
                  platform: AdPlatform.GOOGLE_ADS,
                },
                lock: { mode: 'pessimistic_write' },
              })
            : null;
        if (
          previousConnection &&
          [
            AdPlatformConnectionStatus.REAUTH_REQUIRED,
            AdPlatformConnectionStatus.REVOKED,
          ].includes(previousConnection.status)
        ) {
          // Disconnected accounts no longer count toward usage; reactivation does.
          if (duplicate.status === AdAccountStatus.DISCONNECTED) {
            await this.entitlementService.assertCanConsume(
              workspaceId,
              EntitlementResource.AD_ACCOUNTS,
              1,
              manager,
            );
          } else {
            await this.entitlementService.check(
              workspaceId,
              EntitlementResource.AD_ACCOUNTS,
              0,
              manager,
            );
          }
          Object.assign(duplicate, {
            connectionId: connection.id,
            loginCustomerId: account.loginCustomerId ?? null,
            name: account.name,
            currency: account.currencyCode,
            timezone: account.timeZone,
            status: AdAccountStatus.ACTIVE,
          });
          return this.toAccountResponse(await manager.save(duplicate));
        }
        throw new ConflictException({
          code: 'GOOGLE_ADS_ACCOUNT_ALREADY_REGISTERED',
          message: 'Google Ads account is already registered',
        });
      }

      const reservation = await manager.findOne(GoogleAdsAccountCreation, {
        where: {
          workspaceId,
          customerId: account.customerId,
          status: 'created',
        },
      });
      if (reservation) {
        await this.entitlementService.check(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          0,
          manager,
        );
      } else {
        await this.entitlementService.assertCanConsume(
          workspaceId,
          EntitlementResource.AD_ACCOUNTS,
          1,
          manager,
        );
      }

      const created = manager.create(AdAccount, {
        workspaceId,
        connectionId: connection.id,
        platform: AdPlatform.GOOGLE_ADS,
        externalAccountId: account.customerId,
        loginCustomerId: account.loginCustomerId,
        name: account.name,
        currency: account.currencyCode,
        timezone: account.timeZone,
        status: AdAccountStatus.ACTIVE,
      });
      const saved = await manager.save(created);
      if (reservation) {
        reservation.status = 'connected';
        await manager.save(reservation);
      }
      return this.toAccountResponse(saved);
    });
  }

  async listRegisteredAccounts(workspaceId: string) {
    const accounts = await this.adAccountsRepository.find({
      where: { workspaceId, platform: AdPlatform.GOOGLE_ADS },
      order: { createdAt: 'ASC' },
    });
    return accounts.map((account) => this.toAccountResponse(account));
  }

  private toAccountResponse(account: AdAccount) {
    return {
      id: account.id,
      connectionId: account.connectionId,
      platform: account.platform,
      externalAccountId: account.externalAccountId,
      loginCustomerId: account.loginCustomerId,
      name: account.name,
      currency: account.currency,
      timezone: account.timezone,
      status: account.status,
      lastSyncedAt: account.lastSyncedAt,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
    };
  }
}
