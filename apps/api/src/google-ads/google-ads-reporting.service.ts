import {
  BadGatewayException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdAccount } from '../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../database/entities/enums';
import { GoogleAdsReportQueryDto } from './dto/google-ads-report-query.dto';
import { isConnectableGoogleAdsAccount } from './google-ads-account-policy';
import {
  GoogleAdsHttpError,
  GoogleAdsHttpService,
} from './google-ads-http.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';
import {
  addGoogleAdsMetrics,
  googleAdsMetrics,
  googleAdsReportPeriod,
  reportInteger,
  summarizeGoogleAdsAccounts,
} from './google-ads-report-metrics';
import {
  GoogleAdsAccountReport,
  GoogleAdsCampaignReport,
  GoogleAdsReport,
  GoogleAdsReportRow,
} from './types/google-ads-report.type';

@Injectable()
export class GoogleAdsReportingService {
  constructor(
    private readonly config: ConfigService,
    private readonly http: GoogleAdsHttpService,
    private readonly oauth: GoogleAdsOAuthService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
  ) {}

  async getReport(
    workspaceId: string,
    query: GoogleAdsReportQueryDto,
    timeZone = 'Asia/Seoul',
  ): Promise<GoogleAdsReport> {
    const period = googleAdsReportPeriod(query, timeZone);
    const accounts = await this.accounts.find({
      where: {
        workspaceId,
        platform: AdPlatform.GOOGLE_ADS,
        status: AdAccountStatus.ACTIVE,
        ...(query.accountId ? { id: query.accountId } : {}),
      },
      order: { id: 'ASC' },
    });
    if (query.accountId && !accounts.length) {
      throw new NotFoundException('Registered Google Ads account not found');
    }
    const reports: GoogleAdsAccountReport[] = [];
    const tokens = new Map<string, Promise<string>>();
    // Limit provider fan-out, and share a token refresh within this request.
    for (let offset = 0; offset < accounts.length; offset += 3) {
      reports.push(
        ...(await Promise.all(
          accounts.slice(offset, offset + 3).map((account) => {
            let token = tokens.get(account.connectionId);
            if (!token) {
              token = this.oauth.getAccessToken(
                workspaceId,
                account.connectionId,
              );
              tokens.set(account.connectionId, token);
            }
            return this.accountReport(account, period, token);
          }),
        )),
      );
    }
    const successful = reports.filter(
      (account) => account.status === 'ok',
    ).length;
    return {
      workspaceId,
      dateFrom: period.dateFrom,
      dateTo: period.dateTo,
      fetchedAt: new Date().toISOString(),
      status: !reports.length
        ? 'no_accounts'
        : successful === reports.length
        ? 'ok'
        : successful
        ? 'partial'
        : 'error',
      accounts: reports,
      summaries: summarizeGoogleAdsAccounts(reports),
    };
  }

  private async accountReport(
    account: AdAccount,
    period: ReturnType<typeof googleAdsReportPeriod>,
    tokenPromise: Promise<string>,
  ): Promise<GoogleAdsAccountReport> {
    const result: GoogleAdsAccountReport = {
      accountId: account.id,
      customerId: account.externalAccountId,
      name: account.name,
      currency: account.currency,
      timeZone: account.timezone,
      testAccount: null,
      status: 'error',
      fetchedAt: null,
      error: null,
      campaigns: [],
      daily: [],
      totals: null,
    };
    try {
      const token = await tokenPromise;
      const customerRows = await this.search(
        account,
        token,
        `SELECT customer.id, customer.descriptive_name,
        customer.currency_code, customer.time_zone, customer.test_account, customer.status, customer.manager FROM customer`,
      );
      const customer = customerRows[0]?.customer;
      if (
        !customer ||
        String(customer.id) !== account.externalAccountId ||
        !customer.currencyCode ||
        !customer.timeZone
      ) {
        throw new Error('Incomplete Google Ads customer metadata');
      }
      result.testAccount = Boolean(customer.testAccount);
      result.name = customer.descriptiveName || account.name;
      result.currency = customer.currencyCode;
      result.timeZone = customer.timeZone;
      if (
        customer.manager ||
        !isConnectableGoogleAdsAccount({
          status: customer.status ?? 'UNKNOWN',
          testAccount: result.testAccount,
        })
      ) {
        throw new ConflictException({
          code: 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED',
        });
      }
      // Metadata without date segments preserves paused and zero-activity campaigns.
      const metadata = await this.search(
        account,
        token,
        `SELECT campaign.id, campaign.name, campaign.status,
        campaign.primary_status, campaign.advertising_channel_type, campaign_budget.amount_micros,
        campaign_budget.period FROM campaign ORDER BY campaign.id`,
      );
      const dailyRows = await this.search(
        account,
        token,
        `SELECT campaign.id, segments.date,
        metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value
        FROM campaign WHERE segments.date BETWEEN '${period.dateFrom}' AND '${period.dateTo}'
        ORDER BY segments.date, campaign.id`,
      );
      const campaigns = new Map<string, GoogleAdsCampaignReport>();
      for (const row of metadata) {
        if (!row.campaign?.id)
          throw new Error('Missing Google Ads campaign ID');
        const id = String(row.campaign.id);
        campaigns.set(id, {
          id,
          name: row.campaign.name || `Google Ads ${id}`,
          status: row.campaign.status || 'UNKNOWN',
          primaryStatus: row.campaign.primaryStatus || 'UNKNOWN',
          channel: row.campaign.advertisingChannelType || 'UNKNOWN',
          budgetMicros:
            row.campaignBudget?.amountMicros == null
              ? null
              : reportInteger(row.campaignBudget.amountMicros).toString(),
          budgetPeriod: row.campaignBudget?.period ?? null,
          metrics: googleAdsMetrics(),
        });
      }
      const daily = new Map(
        period.dates.map((date) => [date, { date, ...googleAdsMetrics() }]),
      );
      let totals = googleAdsMetrics();
      for (const row of dailyRows) {
        const campaign = campaigns.get(String(row.campaign?.id));
        const date = row.segments?.date;
        const day = daily.get(date);
        // Don't publish a partial, misleading zero report if provider data is inconsistent.
        if (!campaign || !day)
          throw new Error('Inconsistent Google Ads report row');
        const metrics = googleAdsMetrics(row.metrics);
        campaign.metrics = addGoogleAdsMetrics(campaign.metrics, metrics);
        daily.set(date, { date, ...addGoogleAdsMetrics(day, metrics) });
        totals = addGoogleAdsMetrics(totals, metrics);
      }
      return {
        ...result,
        status: 'ok',
        fetchedAt: new Date().toISOString(),
        campaigns: Array.from(campaigns.values()),
        daily: Array.from(daily.values()),
        totals,
      };
    } catch (error) {
      if (error instanceof GoogleAdsHttpError && error.status === 401) {
        error = new UnauthorizedException({
          code: 'GOOGLE_ADS_REAUTH_REQUIRED',
        });
        try {
          await this.oauth.markReauthorizationRequired(
            account.workspaceId,
            account.connectionId,
            'GOOGLE_ADS_ACCESS_TOKEN_REJECTED',
          );
        } catch (reauthError) {
          if (!(reauthError instanceof UnauthorizedException))
            error = reauthError;
        }
      }
      return { ...result, error: this.safeError(error) };
    }
  }

  private async search(account: AdAccount, token: string, query: string) {
    const version = this.config.get<string>('GOOGLE_ADS_API_VERSION', 'v25');
    if (!/^v\d+$/.test(version)) throw new ServiceUnavailableException();
    if (
      !/^\d{10}$/.test(account.externalAccountId) ||
      (account.loginCustomerId && !/^\d{10}$/.test(account.loginCustomerId))
    ) {
      throw new Error('Invalid registered Google Ads account');
    }
    const rows: GoogleAdsReportRow[] = [];
    const seen = new Set<string>();
    let pageToken: string | undefined;
    do {
      const response = await this.http.postJson<{
        results?: GoogleAdsReportRow[];
        nextPageToken?: string;
      }>(
        `https://googleads.googleapis.com/${version}/customers/${account.externalAccountId}/googleAds:search`,
        { query, ...(pageToken ? { pageToken } : {}) },
        {
          Authorization: `Bearer ${token}`,
          ...(account.loginCustomerId
            ? { 'login-customer-id': account.loginCustomerId }
            : {}),
        },
      );
      if (
        !response ||
        (response.results !== undefined && !Array.isArray(response.results)) ||
        (response.nextPageToken !== undefined &&
          typeof response.nextPageToken !== 'string')
      ) {
        throw new BadGatewayException();
      }
      rows.push(...(response.results ?? []));
      pageToken = response.nextPageToken;
      if (pageToken && seen.has(pageToken)) throw new BadGatewayException();
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return rows;
  }

  private safeError(error: unknown) {
    let code: string;
    if (error instanceof HttpException) {
      const body = error.getResponse();
      code =
        typeof body === 'object' && 'code' in body
          ? String(body.code)
          : undefined;
      if (error instanceof UnauthorizedException)
        code = 'GOOGLE_ADS_REAUTH_REQUIRED';
    }
    if (error instanceof GoogleAdsHttpError) {
      const body = error.body as {
        error?: {
          details?: Array<{
            errors?: Array<{ errorCode?: { authorizationError?: string } }>;
          }>;
        };
      };
      const details = body?.error?.details;
      const codes = Array.isArray(details)
        ? details
            .flatMap((detail) =>
              Array.isArray(detail?.errors) ? detail.errors : [],
            )
            .map((item) => item?.errorCode?.authorizationError)
        : [];
      code = codes.includes('CUSTOMER_NOT_ENABLED')
        ? 'GOOGLE_ADS_CUSTOMER_NOT_ENABLED'
        : error.status === 403
        ? 'GOOGLE_ADS_PERMISSION_DENIED'
        : error.status === 429
        ? 'GOOGLE_ADS_RATE_LIMITED'
        : error.status >= 500
        ? 'GOOGLE_ADS_UPSTREAM_UNAVAILABLE'
        : 'GOOGLE_ADS_REPORT_FAILED';
    }
    const messages: Record<string, string> = {
      GOOGLE_ADS_REAUTH_REQUIRED: 'Google 계정 인증을 다시 연결해 주세요.',
      GOOGLE_ADS_CUSTOMER_NOT_ENABLED:
        'Google Ads 광고계정의 활성화 상태를 확인해 주세요.',
      GOOGLE_ADS_PERMISSION_DENIED:
        'Google Ads 계정 접근 권한 또는 API 접근 수준을 확인해 주세요.',
      GOOGLE_ADS_RATE_LIMITED:
        'Google Ads 조회 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.',
      GOOGLE_ADS_UPSTREAM_UNAVAILABLE:
        'Google Ads에 일시적으로 연결할 수 없습니다.',
      GOOGLE_ADS_REPORT_FAILED:
        'Google Ads 캠페인·성과 정보를 가져오지 못했습니다.',
    };
    if (!messages[code]) code = 'GOOGLE_ADS_REPORT_FAILED';
    return { code, message: messages[code] };
  }
}
