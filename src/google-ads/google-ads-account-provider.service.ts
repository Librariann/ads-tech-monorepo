import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdPlatformConnection } from '../database/entities/advertising.entity';
import {
  AdPlatform,
  AdPlatformConnectionStatus,
  UserStatus,
} from '../database/entities/enums';
import {
  GoogleAdsHttpError,
  GoogleAdsHttpService,
} from './google-ads-http.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';

export type CreationAvailability =
  | 'available'
  | 'not_configured'
  | 'manager_access_required'
  | 'not_eligible'
  | 'temporarily_unavailable'
  | 'subscription_required';

export class GoogleAdsCreationError extends Error {
  constructor(
    readonly code: string,
    readonly availability: CreationAvailability,
    readonly uncertain = false,
  ) {
    super(code);
  }
}

// Ephemeral operator credentials: never persist these in a tenant journal or response.
export type GoogleAdsManagerContext = {
  customerId: string;
  baseUrl: string;
  headers: Record<string, string>;
};
export type CustomerCreationInput = {
  name: string;
  currencyCode: string;
  timeZone: string;
};

@Injectable()
export class GoogleAdsAccountProviderService {
  constructor(
    private readonly config: ConfigService,
    private readonly http: GoogleAdsHttpService,
    private readonly oauth: GoogleAdsOAuthService,
    @InjectRepository(AdPlatformConnection)
    private readonly connections: Repository<AdPlatformConnection>,
  ) {}

  async managerContext(): Promise<GoogleAdsManagerContext> {
    const workspaceId = this.config
      .get<string>('GOOGLE_ADS_MANAGER_WORKSPACE_ID', '')
      .trim();
    const connectionId = this.config
      .get<string>('GOOGLE_ADS_MANAGER_CONNECTION_ID', '')
      .trim();
    const customerId = this.config
      .get<string>('GOOGLE_ADS_MANAGER_CUSTOMER_ID', '')
      .trim();
    const version =
      this.config.get<string>('GOOGLE_ADS_API_VERSION', 'v25').trim() || 'v25';
    if (
      !/^[1-9]\d*$/.test(workspaceId) ||
      !/^[1-9]\d*$/.test(connectionId) ||
      !/^\d{10}$/.test(customerId) ||
      !/^v\d+$/.test(version)
    ) {
      throw new GoogleAdsCreationError(
        'GOOGLE_ADS_ACCOUNT_CREATION_NOT_CONFIGURED',
        'not_configured',
      );
    }
    try {
      const connection = await this.connections.findOne({
        where: {
          id: connectionId,
          workspaceId,
          platform: AdPlatform.GOOGLE_ADS,
          status: AdPlatformConnectionStatus.ACTIVE,
        },
        relations: { createdBy: true },
      });
      if (
        !connection ||
        connection.workspaceId !== workspaceId ||
        connection.id !== connectionId ||
        connection.platform !== AdPlatform.GOOGLE_ADS ||
        connection.status !== AdPlatformConnectionStatus.ACTIVE ||
        connection.createdBy?.isPlatformAdmin !== true ||
        connection.createdBy.status !== UserStatus.ACTIVE ||
        connection.createdBy.deletedAt ||
        !connection.scopes?.includes('https://www.googleapis.com/auth/adwords')
      ) {
        throw this.accessError();
      }
      const token = await this.oauth.getAccessToken(workspaceId, connectionId);
      const context = {
        customerId,
        baseUrl: `https://googleads.googleapis.com/${version}`,
        headers: {
          Authorization: `Bearer ${token}`,
          'login-customer-id': customerId,
        },
      };
      const response = await this.http.postJson<{
        results?: {
          customer?: { id?: string; manager?: boolean; status?: string };
        }[];
      }>(
        `${context.baseUrl}/customers/${customerId}/googleAds:search`,
        {
          query: `SELECT customer.id, customer.manager, customer.status FROM customer WHERE customer.id = ${customerId}`,
        },
        context.headers,
      );
      const customer = response.results?.[0]?.customer;
      if (
        response.results?.length !== 1 ||
        customer?.id !== customerId ||
        customer.manager !== true ||
        customer.status !== 'ENABLED'
      )
        throw this.accessError();
      return context;
    } catch (error) {
      // OAuth failures can carry connection details. Only our fixed codes leave this boundary.
      if (error instanceof GoogleAdsCreationError) throw error;
      if (error instanceof GoogleAdsHttpError) throw this.classify(error);
      const status = (error as { getStatus?: () => number })?.getStatus?.();
      if (status === 401 || status === 403 || status === 404)
        throw this.accessError();
      throw new GoogleAdsCreationError(
        'GOOGLE_ADS_MANAGER_UNAVAILABLE',
        'temporarily_unavailable',
      );
    }
  }

  async prepare(
    input: CustomerCreationInput = {
      name: 'Account eligibility validation',
      currencyCode: 'KRW',
      timeZone: 'Asia/Seoul',
    },
  ) {
    const context = await this.managerContext();
    try {
      await this.http.postJson(
        `${context.baseUrl}/customers/${context.customerId}:createCustomerClient`,
        { customerClient: this.customer(input), validateOnly: true },
        context.headers,
      );
      return context;
    } catch (error) {
      throw this.classify(error);
    }
  }

  async create(context: GoogleAdsManagerContext, input: CustomerCreationInput) {
    try {
      const response = await this.http.postJson<{ resourceName?: string }>(
        `${context.baseUrl}/customers/${context.customerId}:createCustomerClient`,
        { customerClient: this.customer(input) },
        context.headers,
      );
      const id = /^customers\/(\d{10})$/.exec(response.resourceName ?? '')?.[1];
      if (!id)
        throw new GoogleAdsCreationError(
          'GOOGLE_ADS_ACCOUNT_CREATION_UNKNOWN',
          'temporarily_unavailable',
          true,
        );
      return id;
    } catch (error) {
      throw this.classify(error);
    }
  }

  async invite(
    context: GoogleAdsManagerContext,
    customerId: string,
    email: string,
  ) {
    try {
      const result = await this.http.postJson<{
        result?: { resourceName?: string };
      }>(
        `${context.baseUrl}/customers/${customerId}/customerUserAccessInvitations:mutate`,
        { operation: { create: { emailAddress: email, accessRole: 'ADMIN' } } },
        context.headers,
      );
      if (
        !result.result?.resourceName?.startsWith(
          `customers/${customerId}/customerUserAccessInvitations/`,
        )
      ) {
        throw new GoogleAdsCreationError(
          'GOOGLE_ADS_INVITATION_UNKNOWN',
          'temporarily_unavailable',
          true,
        );
      }
    } catch (error) {
      throw this.classify(error);
    }
  }

  classify(error: unknown): GoogleAdsCreationError {
    if (error instanceof GoogleAdsCreationError) return error;
    if (!(error instanceof GoogleAdsHttpError)) {
      return new GoogleAdsCreationError(
        'GOOGLE_ADS_UPSTREAM_UNAVAILABLE',
        'temporarily_unavailable',
        true,
      );
    }
    const body = error.body as {
      error?: {
        details?: { errors?: { errorCode?: Record<string, unknown> }[] }[];
      };
    };
    const details = body?.error?.details;
    const codes = Array.isArray(details)
      ? details.flatMap((detail) =>
          Array.isArray(detail?.errors)
            ? detail.errors.flatMap((item) =>
                item?.errorCode && typeof item.errorCode === 'object'
                  ? Object.values(item.errorCode)
                  : [],
              )
            : [],
        )
      : [];
    if (
      codes.includes('DEVELOPER_TOKEN_NOT_APPROVED') ||
      codes.includes('CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION')
    ) {
      return new GoogleAdsCreationError(
        'GOOGLE_ADS_ACCOUNT_CREATION_API_ACCESS_REQUIRED',
        'not_eligible',
      );
    }
    for (const code of [
      'CREATION_DENIED_INELIGIBLE_MCC',
      'CREATION_DENIED_FOR_POLICY_VIOLATION',
    ]) {
      if (codes.includes(code))
        return new GoogleAdsCreationError(
          'GOOGLE_ADS_ACCOUNT_CREATION_NOT_ELIGIBLE',
          'not_eligible',
        );
    }
    if (error.status >= 500 || error.status === 408 || error.status === 409) {
      return new GoogleAdsCreationError(
        'GOOGLE_ADS_OPERATION_UNKNOWN',
        'temporarily_unavailable',
        true,
      );
    }
    if (
      error.status === 429 ||
      codes.some(
        (code) =>
          typeof code === 'string' &&
          [
            'RESOURCE_EXHAUSTED',
            'RESOURCE_TEMPORARILY_EXHAUSTED',
            'TOO_MANY_ACCOUNTS',
            'TOO_MANY_ACCOUNTS_AT_MANAGER',
            'MAX_DEPTH_EXCEEDED',
            'EXCESSIVE_SHORT_TERM_QUERY_RESOURCE_CONSUMPTION',
            'EXCESSIVE_LONG_TERM_QUERY_RESOURCE_CONSUMPTION',
          ].includes(code),
      )
    ) {
      return new GoogleAdsCreationError(
        'GOOGLE_ADS_PROVIDER_QUOTA_EXCEEDED',
        'temporarily_unavailable',
      );
    }
    if (error.status === 401 || error.status === 403) return this.accessError();
    return new GoogleAdsCreationError(
      'GOOGLE_ADS_REQUEST_REJECTED',
      'temporarily_unavailable',
    );
  }

  private customer(input: CustomerCreationInput) {
    return {
      descriptiveName: input.name,
      currencyCode: input.currencyCode,
      timeZone: input.timeZone,
    };
  }

  private accessError() {
    return new GoogleAdsCreationError(
      'GOOGLE_ADS_MANAGER_ACCESS_REQUIRED',
      'manager_access_required',
    );
  }
}
