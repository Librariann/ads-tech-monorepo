import {
  BadGatewayException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleAdsHttpService } from './google-ads-http.service';
import { GoogleAdsHttpError } from './google-ads-http.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';
import {
  allowLocalGoogleAdsTestAccounts,
  isConnectableGoogleAdsAccount,
} from './google-ads-account-policy';
import {
  AccessibleGoogleAdsAccount,
  GoogleAdsSearchResponse,
} from './types/google-ads.type';

type ListAccessibleCustomersResponse = {
  resourceNames?: string[];
};

@Injectable()
export class GoogleAdsApiService {
  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: GoogleAdsHttpService,
    private readonly oauthService: GoogleAdsOAuthService,
  ) {}

  async listAccessibleAccounts(workspaceId: string, connectionId: string) {
    try {
      const accessToken = await this.oauthService.getAccessToken(
        workspaceId,
        connectionId,
      );
      const headers = this.headers(accessToken);
      const response =
        await this.httpService.get<ListAccessibleCustomersResponse>(
          `${this.baseUrl()}/customers:listAccessibleCustomers`,
          headers,
        );
      const customerIds = (response.resourceNames ?? []).map((resourceName) =>
        this.customerIdFromResourceName(resourceName),
      );

      const directAccounts: AccessibleGoogleAdsAccount[] = [];
      let disabledAccounts = 0;
      for (const customerId of customerIds) {
        try {
          directAccounts.push(
            await this.getDirectAccount(customerId, accessToken),
          );
        } catch (error) {
          if (!this.isCustomerNotEnabled(error)) throw error;
          disabledAccounts++;
        }
      }
      if (!directAccounts.length && disabledAccounts > 0) {
        throw new ConflictException({
          code: 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED',
          message: 'The accessible Google Ads accounts are not enabled',
        });
      }

      const accounts = new Map<string, AccessibleGoogleAdsAccount>();
      for (const account of directAccounts) {
        accounts.set(account.customerId, account);
      }

      for (const manager of directAccounts.filter(
        (account) => account.manager,
      )) {
        const children = await this.getManagerHierarchy(
          manager.customerId,
          accessToken,
        );
        for (const child of children) {
          if (!accounts.has(child.customerId)) {
            accounts.set(child.customerId, child);
          }
        }
      }

      return Array.from(accounts.values()).sort((left, right) => {
        if (left.manager !== right.manager) {
          return left.manager ? -1 : 1;
        }
        return left.name.localeCompare(right.name);
      });
    } catch (error) {
      if (error instanceof GoogleAdsHttpError && error.status === 401) {
        return this.oauthService.markReauthorizationRequired(
          workspaceId,
          connectionId,
          'GOOGLE_ADS_ACCESS_TOKEN_REJECTED',
        );
      }
      if (error instanceof GoogleAdsHttpError) {
        throw new BadGatewayException({
          code: 'GOOGLE_ADS_API_ERROR',
          message: 'Google Ads rejected the API request',
        });
      }
      throw error;
    }
  }

  private async getDirectAccount(customerId: string, accessToken: string) {
    const response = await this.search(
      customerId,
      `SELECT
        customer.id,
        customer.descriptive_name,
        customer.manager,
        customer.currency_code,
        customer.time_zone,
        customer.status,
        customer.test_account
      FROM customer`,
      accessToken,
    );
    const customer = response.results?.[0]?.customer;
    if (!customer) {
      throw new BadGatewayException('Google Ads customer data is missing');
    }

    return {
      customerId: customer.id,
      name: customer.descriptiveName || `Google Ads ${customer.id}`,
      currencyCode: customer.currencyCode || '',
      timeZone: customer.timeZone || '',
      manager: Boolean(customer.manager),
      testAccount: Boolean(customer.testAccount),
      status: customer.status || 'UNKNOWN',
    };
  }

  private async getManagerHierarchy(
    managerCustomerId: string,
    accessToken: string,
  ) {
    const query = `SELECT
      customer_client.id,
      customer_client.descriptive_name,
      customer_client.manager,
      customer_client.currency_code,
      customer_client.time_zone,
      customer_client.status,
      customer_client.test_account,
      customer_client.level
    FROM customer_client${
      allowLocalGoogleAdsTestAccounts()
        ? ''
        : " WHERE customer_client.status = 'ENABLED'"
    }`;
    const accounts: AccessibleGoogleAdsAccount[] = [];
    let pageToken: string | undefined;

    do {
      const response = await this.search(
        managerCustomerId,
        query,
        accessToken,
        managerCustomerId,
        pageToken,
      );
      for (const result of response.results ?? []) {
        const customer = result.customerClient;
        if (
          !customer ||
          customer.id === managerCustomerId ||
          !isConnectableGoogleAdsAccount({
            status: customer.status || 'UNKNOWN',
            testAccount: Boolean(customer.testAccount),
          })
        ) {
          continue;
        }
        accounts.push({
          customerId: customer.id,
          name: customer.descriptiveName || `Google Ads ${customer.id}`,
          currencyCode: customer.currencyCode || '',
          timeZone: customer.timeZone || '',
          manager: Boolean(customer.manager),
          testAccount: Boolean(customer.testAccount),
          status: customer.status || 'UNKNOWN',
          loginCustomerId: managerCustomerId,
        });
      }
      pageToken = response.nextPageToken;
    } while (pageToken);

    return accounts;
  }

  private search(
    customerId: string,
    query: string,
    accessToken: string,
    loginCustomerId?: string,
    pageToken?: string,
  ) {
    return this.httpService.postJson<GoogleAdsSearchResponse>(
      `${this.baseUrl()}/customers/${customerId}/googleAds:search`,
      pageToken ? { query, pageToken } : { query },
      this.headers(accessToken, loginCustomerId),
    );
  }

  private headers(accessToken: string, loginCustomerId?: string) {
    return {
      Authorization: `Bearer ${accessToken}`,
      ...(loginCustomerId ? { 'login-customer-id': loginCustomerId } : {}),
    };
  }

  private isCustomerNotEnabled(error: unknown) {
    if (!(error instanceof GoogleAdsHttpError) || error.status !== 403)
      return false;
    const body = error.body as {
      error?: {
        details?: {
          errors?: { errorCode?: { authorizationError?: string } }[];
        }[];
      };
    } | null;
    const details = body?.error?.details;
    return (
      Array.isArray(details) &&
      details.some(
        (detail) =>
          Array.isArray(detail?.errors) &&
          detail.errors.some(
            (item) =>
              item?.errorCode?.authorizationError === 'CUSTOMER_NOT_ENABLED',
          ),
      )
    );
  }

  private baseUrl() {
    const version =
      this.configService.get<string>('GOOGLE_ADS_API_VERSION', 'v25').trim() ||
      'v25';
    if (!/^v\d+$/.test(version)) {
      throw new ServiceUnavailableException(
        'GOOGLE_ADS_API_VERSION is invalid',
      );
    }
    return `https://googleads.googleapis.com/${version}`;
  }

  private customerIdFromResourceName(resourceName: string) {
    const match = /^customers\/(\d{10})$/.exec(resourceName);
    if (!match) {
      throw new BadGatewayException(
        'Google returned an invalid customer resource name',
      );
    }
    return match[1];
  }
}
