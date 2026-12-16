import {
  BadGatewayException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleAdsHttpService } from './http.service';

type CustomerAccess = {
  account: { externalAccountId: string; loginCustomerId?: string };
  token: string;
};

type SearchPage<Row> = { results?: Row[]; nextPageToken?: string };
type SearchLimits = { maxPages: number; maxRows: number; errorCode: string };
type MutationResult = {
  partialFailureError?: unknown;
  mutateOperationResponses?: Record<string, { resourceName?: string }>[];
};

type Scope = 'accounts' | 'advertising';

export function googleAdsBaseUrl(config: ConfigService, scope: Scope) {
  const raw = config.get<string>('GOOGLE_ADS_API_VERSION', 'v25');
  // Account setup accepts an empty setting. Ad operations require an explicit
  // valid version when the setting is present.
  const version = scope === 'accounts' ? raw?.trim() || 'v25' : raw;
  if (typeof version !== 'string' || !/^v\d+$/.test(version)) return null;
  return `https://googleads.googleapis.com/${version}`;
}

export function googleAdsHeaders(token: string, loginCustomerId?: string) {
  return {
    Authorization: `Bearer ${token}`,
    ...(loginCustomerId ? { 'login-customer-id': loginCustomerId } : {}),
  };
}

@Injectable()
export class GoogleAdsClient {
  constructor(
    private readonly config: ConfigService,
    private readonly http: GoogleAdsHttpService,
  ) {}

  private baseUrl(scope: Scope) {
    const url = googleAdsBaseUrl(this.config, scope);
    if (!url) {
      if (scope === 'accounts') {
        throw new ServiceUnavailableException(
          'GOOGLE_ADS_API_VERSION is invalid',
        );
      }
      throw new ServiceUnavailableException();
    }
    return url;
  }

  listAccessibleCustomers(token: string) {
    return this.http.get<{ resourceNames?: string[] }>(
      `${this.baseUrl('accounts')}/customers:listAccessibleCustomers`,
      googleAdsHeaders(token),
    );
  }

  searchPage<Row>(
    { account, token }: CustomerAccess,
    query: string,
    pageToken?: string,
    scope: Scope = 'advertising',
  ) {
    return this.http.postJson<SearchPage<Row>>(
      `${this.baseUrl(scope)}/customers/${
        account.externalAccountId
      }/googleAds:search`,
      pageToken ? { query, pageToken } : { query },
      googleAdsHeaders(token, account.loginCustomerId),
    );
  }

  async search<Row>(
    access: CustomerAccess,
    query: string,
    limits?: SearchLimits,
  ) {
    const rows: Row[] = [];
    const seen = new Set<string>();
    const invalid = () =>
      limits
        ? new BadGatewayException({ code: limits.errorCode })
        : new BadGatewayException();
    let pageToken: string | undefined;
    do {
      const page = await this.searchPage<Row>(access, query, pageToken);
      if (
        !page ||
        (page.results !== undefined && !Array.isArray(page.results)) ||
        (page.nextPageToken !== undefined &&
          typeof page.nextPageToken !== 'string')
      )
        throw invalid();
      rows.push(...(page.results ?? []));
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (
          seen.has(pageToken) ||
          (limits &&
            (seen.size >= limits.maxPages || rows.length > limits.maxRows))
        )
          throw invalid();
        seen.add(pageToken);
      }
    } while (pageToken);
    return rows;
  }

  prepareMutation(
    { account, token }: CustomerAccess,
    mutateOperations: object[],
  ) {
    const url = `${this.baseUrl('advertising')}/customers/${
      account.externalAccountId
    }/googleAds:mutate`;
    const headers = googleAdsHeaders(token, account.loginCustomerId);
    return () =>
      this.http.postJson<MutationResult>(
        url,
        { partialFailure: false, mutateOperations },
        headers,
      );
  }

  mutate(access: CustomerAccess, operations: object[]) {
    const send = this.prepareMutation(access, operations);
    return send();
  }
}
