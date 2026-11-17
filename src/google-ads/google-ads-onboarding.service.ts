import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ActiveSubscriptionRequiredException } from '../billing/entitlement-errors';
import { EntitlementService } from '../billing/entitlement.service';
import {
  AdAccountStatus,
  AdPlatformConnectionStatus,
  EntitlementResource,
} from '../database/entities/enums';
import { GoogleAdsConnectionsService } from './google-ads-connections.service';
import { AccessibleGoogleAdsAccount } from './types/google-ads.type';
import { isConnectableGoogleAdsAccount } from './google-ads-account-policy';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  GoogleAdsAccountCreation,
  RESERVED_CREATION_STATUSES,
} from '../database/entities/google-ads-account-creation.entity';

export type GoogleAdsOnboardingStatus =
  | 'subscription_required'
  | 'authorization_required'
  | 'reauthorization_required'
  | 'account_setup_required'
  | 'account_selection_required'
  | 'connected'
  | 'account_limit_reached';

export type GoogleAdsOnboardingResponse = {
  status: GoogleAdsOnboardingStatus;
  reason?:
    | 'no_accounts'
    | 'account_not_enabled'
    | 'manager_only'
    | 'no_enabled_accounts';
  connectionId?: string;
  connections: Awaited<
    ReturnType<GoogleAdsConnectionsService['listConnections']>
  >;
  accounts: Awaited<
    ReturnType<GoogleAdsConnectionsService['listRegisteredAccounts']>
  >;
  availableAccounts: AccessibleGoogleAdsAccount[];
  reservedCustomerIds?: string[];
  entitlement: { currentUsage: number; limit: number | null } | null;
};

@Injectable()
export class GoogleAdsOnboardingService {
  constructor(
    private readonly connectionsService: GoogleAdsConnectionsService,
    private readonly entitlementService: EntitlementService,
    @InjectRepository(GoogleAdsAccountCreation)
    private readonly creationsRepository: Repository<GoogleAdsAccountCreation>,
  ) {}

  async getOnboarding(
    workspaceId: string,
    requestedConnectionId?: string,
  ): Promise<GoogleAdsOnboardingResponse> {
    const [connections, accounts] = await Promise.all([
      this.connectionsService.listConnections(workspaceId),
      this.connectionsService.listRegisteredAccounts(workspaceId),
    ]);
    const reservations = await this.creationsRepository.find({
      where: { workspaceId, status: In(RESERVED_CREATION_STATUSES) },
    });
    const newestFirst = [...connections].sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        right.id.length - left.id.length ||
        right.id.localeCompare(left.id),
    );
    const connection = requestedConnectionId
      ? connections.find((item) => item.id === requestedConnectionId)
      : newestFirst.find(
          (item) => item.status === AdPlatformConnectionStatus.ACTIVE,
        ) ||
        newestFirst.find(
          (item) => item.status === AdPlatformConnectionStatus.REAUTH_REQUIRED,
        );
    if (requestedConnectionId && !connection) {
      throw new NotFoundException('Google Ads connection not found');
    }

    const result: GoogleAdsOnboardingResponse = {
      status: 'authorization_required',
      ...(connection ? { connectionId: connection.id } : {}),
      connections,
      accounts,
      availableAccounts: [],
      reservedCustomerIds: reservations.flatMap((row) =>
        row.customerId ? [row.customerId] : [],
      ),
      entitlement: null,
    };
    try {
      const { currentUsage, limit } = await this.entitlementService.check(
        workspaceId,
        EntitlementResource.AD_ACCOUNTS,
        0,
      );
      result.entitlement = { currentUsage, limit };
    } catch (error) {
      if (!(error instanceof ActiveSubscriptionRequiredException)) throw error;
      return { ...result, status: 'subscription_required' };
    }

    if (
      !connection ||
      connection.status !== AdPlatformConnectionStatus.ACTIVE
    ) {
      return {
        ...result,
        status:
          connection?.status === AdPlatformConnectionStatus.REAUTH_REQUIRED
            ? 'reauthorization_required'
            : 'authorization_required',
      };
    }

    let accessibleAccounts: AccessibleGoogleAdsAccount[];
    try {
      accessibleAccounts = await this.connectionsService.listAccessibleAccounts(
        workspaceId,
        connection.id,
      );
    } catch (error) {
      if (
        error instanceof ConflictException &&
        this.errorCode(error) === 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED'
      ) {
        return {
          ...result,
          status: 'account_setup_required',
          reason: 'account_not_enabled',
        };
      }
      if (
        error instanceof UnauthorizedException &&
        this.errorCode(error) === 'GOOGLE_ADS_REAUTH_REQUIRED'
      ) {
        // The API/OAuth service owns the persistent reauthorization transition.
        result.connections = await this.connectionsService.listConnections(
          workspaceId,
        );
        return { ...result, status: 'reauthorization_required' };
      }
      throw error;
    }

    if (!accessibleAccounts.length) {
      return {
        ...result,
        status: 'account_setup_required',
        reason: 'no_accounts',
      };
    }
    const advertisers = accessibleAccounts.filter(
      (account) => !account.manager,
    );
    if (!advertisers.length) {
      return {
        ...result,
        status: 'account_setup_required',
        reason: 'manager_only',
      };
    }
    const enabled = advertisers.filter((account) =>
      isConnectableGoogleAdsAccount(account),
    );
    if (!enabled.length) {
      return {
        ...result,
        status: 'account_setup_required',
        reason: 'no_enabled_accounts',
      };
    }

    const registered = new Map(
      accounts.map((account) => [account.externalAccountId, account]),
    );
    const reconnectable = (account: (typeof accounts)[number]) =>
      account.connectionId !== connection.id &&
      connections.some(
        (item) =>
          item.id === account.connectionId &&
          [
            AdPlatformConnectionStatus.REAUTH_REQUIRED,
            AdPlatformConnectionStatus.REVOKED,
          ].includes(item.status),
      );
    result.availableAccounts = enabled.filter((candidate) => {
      const account = registered.get(candidate.customerId);
      return !account || reconnectable(account);
    });
    const connected = enabled.some((candidate) => {
      const account = registered.get(candidate.customerId);
      return (
        account?.connectionId === connection.id &&
        account.status === AdAccountStatus.ACTIVE
      );
    });
    if (connected) return { ...result, status: 'connected' };

    const full =
      result.entitlement.limit !== null &&
      result.entitlement.currentUsage >= result.entitlement.limit;
    const canReconnectWithoutConsumption = result.availableAccounts.some(
      (candidate) => {
        const account = registered.get(candidate.customerId);
        return account && account.status !== AdAccountStatus.DISCONNECTED;
      },
    );
    const canConnectReservation = result.availableAccounts.some((candidate) =>
      reservations.some(
        (reservation) =>
          reservation.status === 'created' &&
          reservation.customerId === candidate.customerId,
      ),
    );
    if (result.availableAccounts.length) {
      return {
        ...result,
        status:
          full && !canReconnectWithoutConsumption && !canConnectReservation
            ? 'account_limit_reached'
            : 'account_selection_required',
      };
    }
    const alreadyConnected = enabled.some((candidate) => {
      const account = registered.get(candidate.customerId);
      return (
        account?.status === AdAccountStatus.ACTIVE &&
        connections.some(
          (item) =>
            item.id === account.connectionId &&
            item.status === AdPlatformConnectionStatus.ACTIVE,
        )
      );
    });
    if (alreadyConnected) return { ...result, status: 'connected' };
    return full
      ? { ...result, status: 'account_limit_reached' }
      : {
          ...result,
          status: 'account_setup_required',
          reason: 'no_enabled_accounts',
        };
  }

  private errorCode(error: ConflictException | UnauthorizedException) {
    const response = error.getResponse();
    return typeof response === 'object' && 'code' in response
      ? response.code
      : undefined;
  }
}
