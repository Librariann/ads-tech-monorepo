import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import * as https from 'https';
import { ClientRequest } from 'http';
import {
  MetaAccount,
  MetaCampaign,
  MetaInsight,
  MetaTokenExchange,
} from '../meta-ads.types';

const REQUIRED_CONFIG = [
  'META_APP_ID',
  'META_APP_SECRET',
  'META_GRAPH_API_VERSION',
  'META_REDIRECT_URI',
];
const VERSION = /^v\d+\.\d+$/;
const INTEGER = /^\d+$/;
const DECIMAL = /^\d+(?:\.\d+)?$/;
const ACCOUNT_FIELDS =
  'id,account_id,name,currency,timezone_name,account_status';
const CAMPAIGN_STATES = [
  'ACTIVE',
  'ARCHIVED',
  'DELETED',
  'IN_PROCESS',
  'PAUSED',
  'WITH_ISSUES',
];
const MAX_PAGES = 100;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export class MetaAdsGraphError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly reauthorizationRequired = false,
  ) {
    super(code);
    this.name = 'MetaAdsGraphError';
  }
}

@Injectable()
export class MetaAdsGraphService {
  constructor(private readonly config: ConfigService) {}

  configuration(): { configured: boolean; missing: string[] } {
    const missing = REQUIRED_CONFIG.filter((key) => {
      const value = this.configValue(key);
      return !this.validConfig(key, value);
    });
    return { configured: missing.length === 0, missing };
  }

  requiredConfig(key: string): string {
    const value = this.configValue(key);
    if (!this.validConfig(key, value)) {
      throw this.notConfigured();
    }
    return value;
  }

  apiVersion(): string {
    return this.requiredConfig('META_GRAPH_API_VERSION');
  }

  async exchangeCode(code: string): Promise<MetaTokenExchange> {
    this.ensureConfigured();
    this.inputString(code);
    const credentials = {
      client_id: this.requiredConfig('META_APP_ID'),
      client_secret: this.requiredConfig('META_APP_SECRET'),
    };
    const short = await this.request('/oauth/access_token', 'POST', {
      ...credentials,
      redirect_uri: this.requiredConfig('META_REDIRECT_URI'),
      code,
    });
    const shortToken = this.token(short.access_token);
    const issuedAt = Date.now();
    const long = await this.request(
      '/oauth/access_token',
      'POST',
      {
        ...credentials,
        grant_type: 'fb_exchange_token',
        fb_exchange_token: shortToken,
        appsecret_proof: this.proof(shortToken),
      },
      shortToken,
    );
    const accessToken = this.token(long.access_token);
    const debug = await this.request(
      '/debug_token',
      'GET',
      { input_token: accessToken },
      `${credentials.client_id}|${credentials.client_secret}`,
    );
    const data = this.object(debug.data);
    if (
      data.is_valid !== true ||
      data.app_id !== credentials.client_id ||
      (data.type !== undefined && data.type !== 'USER')
    ) {
      throw this.reauthorization();
    }
    const externalUserId = this.integer(data.user_id);
    if (
      !Array.isArray(data.scopes) ||
      !data.scopes.every(
        (scope) => typeof scope === 'string' && scope.length > 0,
      )
    ) {
      throw this.invalidResponse();
    }
    const scopes = [...new Set(data.scopes as string[])];
    if (
      !scopes.some(
        (scope) => scope === 'ads_read' || scope === 'ads_management',
      )
    ) {
      throw new MetaAdsGraphError('META_ADS_PERMISSION_REQUIRED', 403);
    }

    // Zero is Meta's non-expiring sentinel, not an epoch expiry.
    const expiries = [data.expires_at, data.data_access_expires_at].map(
      (value) => {
        if (
          typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value < 0 ||
          value > 8_640_000_000_000
        ) {
          throw this.invalidResponse();
        }
        return value * 1000;
      },
    );
    if (long.expires_in !== undefined) {
      if (
        typeof long.expires_in !== 'number' ||
        !Number.isSafeInteger(long.expires_in) ||
        long.expires_in <= 0 ||
        long.expires_in > (8_640_000_000_000_000 - issuedAt) / 1000
      ) {
        throw this.invalidResponse();
      }
      expiries.push(issuedAt + long.expires_in * 1000);
    }
    const finiteExpiries = expiries.filter((expiry) => expiry > 0);
    if (!finiteExpiries.length) throw this.invalidResponse();
    const expiresAt = new Date(Math.min(...finiteExpiries));
    if (expiresAt.getTime() <= Date.now()) throw this.reauthorization();
    return { accessToken, expiresAt, externalUserId, scopes };
  }

  async listAccounts(accessToken: string): Promise<MetaAccount[]> {
    const rows = await this.pages('/me/adaccounts', accessToken, {
      fields: ACCOUNT_FIELDS,
    });
    const accounts = rows.map((row) => this.account(row));
    return this.unique(accounts, (account) => account.externalAccountId);
  }

  async getAccount(
    accessToken: string,
    externalAccountId: string,
  ): Promise<MetaAccount> {
    const id = this.accountId(externalAccountId);
    const result = this.account(
      await this.userRequest(`/act_${id}`, accessToken, {
        fields: ACCOUNT_FIELDS,
      }),
    );
    if (result.externalAccountId !== id) throw this.invalidResponse();
    return result;
  }

  async campaigns(
    accessToken: string,
    externalAccountId: string,
  ): Promise<MetaCampaign[]> {
    const rows = await this.pages(
      `/act_${this.accountId(externalAccountId)}/campaigns`,
      accessToken,
      {
        fields:
          'id,name,status,effective_status,objective,daily_budget,lifetime_budget',
        effective_status: JSON.stringify(CAMPAIGN_STATES),
      },
    );
    const campaigns = rows.map((value): MetaCampaign => {
      const row = this.object(value);
      return {
        id: this.integer(row.id),
        name: this.text(row.name),
        status: this.text(row.status),
        effectiveStatus: this.text(row.effective_status),
        objective: this.text(row.objective),
        dailyBudget: this.nullableInteger(row.daily_budget),
        lifetimeBudget: this.nullableInteger(row.lifetime_budget),
      };
    });
    return this.unique(campaigns, (campaign) => campaign.id);
  }

  async insights(
    accessToken: string,
    externalAccountId: string,
    dateFrom: string,
    dateTo: string,
    level: 'account' | 'campaign',
  ): Promise<MetaInsight[]> {
    if (
      !this.validDate(dateFrom) ||
      !this.validDate(dateTo) ||
      dateFrom > dateTo ||
      (level !== 'account' && level !== 'campaign')
    ) {
      throw new MetaAdsGraphError('META_ADS_INVALID_REQUEST', 400);
    }
    const rows = await this.pages(
      `/act_${this.accountId(externalAccountId)}/insights`,
      accessToken,
      {
        fields: [
          'account_currency',
          ...(level === 'campaign' ? ['campaign_id'] : []),
          'impressions',
          'clicks',
          'spend',
          'reach',
        ].join(','),
        level,
        time_range: JSON.stringify({ since: dateFrom, until: dateTo }),
      },
    );
    return rows.map((value): MetaInsight => {
      const row = this.object(value);
      return {
        ...(level === 'campaign'
          ? { campaignId: this.integer(row.campaign_id) }
          : {}),
        currency: this.currency(row.account_currency),
        impressions: this.integer(row.impressions),
        clicks: this.integer(row.clicks),
        spend: this.decimal(row.spend),
        reach: this.nullableInteger(row.reach),
      };
    });
  }

  private async pages(
    endpoint: string,
    token: string,
    params: Record<string, string>,
  ): Promise<unknown[]> {
    const rows: unknown[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.userRequest(endpoint, token, {
        ...params,
        limit: '100',
        ...(after !== undefined ? { after } : {}),
      });
      if (!Array.isArray(body.data)) throw this.invalidResponse();
      for (const row of body.data) rows.push(row);
      if (body.paging === undefined) return rows;
      const paging = this.object(body.paging);
      if (paging.next === undefined) return rows;
      if (typeof paging.next !== 'string' || !paging.next.length) {
        throw this.invalidResponse();
      }
      // next is only a continuation marker. Its URL and query are never used.
      const cursor = this.object(paging.cursors).after;
      if (
        typeof cursor !== 'string' ||
        !cursor.length ||
        cursor.length > 4096 ||
        /[\x00-\x1f\x7f]/.test(cursor) ||
        seen.has(cursor)
      ) {
        throw this.invalidResponse();
      }
      seen.add(cursor);
      after = cursor;
    }
    throw new MetaAdsGraphError('META_ADS_PAGINATION_LIMIT', 502);
  }

  private userRequest(
    endpoint: string,
    token: string,
    params: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    this.ensureConfigured();
    this.inputString(token);
    return this.request(
      endpoint,
      'GET',
      { ...params, appsecret_proof: this.proof(token) },
      token,
    );
  }

  private request(
    endpoint: string,
    method: 'GET' | 'POST',
    params: Record<string, string>,
    bearer?: string,
  ): Promise<Record<string, unknown>> {
    const version = this.apiVersion();
    const encoded = new URLSearchParams(params).toString();
    const body = method === 'POST' ? encoded : undefined;
    return new Promise((resolve, reject) => {
      let request: ClientRequest | undefined;
      let finished = false;
      const fail = (error: MetaAdsGraphError) => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        reject(error);
        request?.destroy();
      };
      // An absolute deadline also bounds DNS, TLS, and slow-drip responses.
      const timeout = setTimeout(
        () => fail(new MetaAdsGraphError('META_ADS_UPSTREAM_TIMEOUT', 504)),
        TIMEOUT_MS,
      );
      try {
        request = https.request(
          {
            protocol: 'https:',
            hostname: 'graph.facebook.com',
            port: 443,
            rejectUnauthorized: true,
            method,
            path: `/${version}${endpoint}${
              method === 'GET' ? `?${encoded}` : ''
            }`,
            headers: {
              Accept: 'application/json',
              'Accept-Encoding': 'identity',
              ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
              ...(body !== undefined
                ? {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Content-Length': Buffer.byteLength(body),
                  }
                : {}),
            },
          },
          (response) => {
            if (finished) {
              response.destroy();
              return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            response.on('error', () => fail(this.unavailable()));
            response.on('aborted', () => fail(this.unavailable()));
            response.on('close', () => {
              if (!response.complete) fail(this.unavailable());
            });
            response.on('data', (chunk: Buffer | string) => {
              if (finished) return;
              const buffer = Buffer.isBuffer(chunk)
                ? chunk
                : Buffer.from(chunk);
              size += buffer.length;
              if (size > MAX_RESPONSE_BYTES) {
                fail(new MetaAdsGraphError('META_ADS_RESPONSE_TOO_LARGE', 502));
                return;
              }
              chunks.push(buffer);
            });
            response.on('end', () => {
              if (finished) return;
              try {
                const status = response.statusCode ?? 0;
                if (status >= 300 && status < 400) throw this.unavailable();
                let parsed: Record<string, unknown>;
                try {
                  parsed = this.object(
                    JSON.parse(Buffer.concat(chunks).toString('utf8')),
                  );
                } catch {
                  if (status < 200 || status >= 300) {
                    throw this.providerError(status);
                  }
                  throw this.invalidResponse();
                }
                if (
                  status < 200 ||
                  status >= 300 ||
                  parsed.error !== undefined
                ) {
                  throw this.providerError(status, parsed.error);
                }
                finished = true;
                clearTimeout(timeout);
                resolve(parsed);
              } catch (error) {
                fail(
                  error instanceof MetaAdsGraphError
                    ? error
                    : this.unavailable(),
                );
              }
            });
          },
        );
        request.on('error', () => fail(this.unavailable()));
        request.end(body);
      } catch {
        fail(this.unavailable());
      }
    });
  }

  private providerError(status: number, error?: unknown): MetaAdsGraphError {
    const code =
      error && typeof error === 'object' && !Array.isArray(error)
        ? (error as Record<string, unknown>).code
        : undefined;
    if (code === 190 || code === 102) return this.reauthorization();
    if (code === 200 || code === 10) {
      return new MetaAdsGraphError('META_ADS_PERMISSION_REQUIRED', 403);
    }
    if ([4, 17, 32, 613].includes(code as number) || status === 429) {
      return new MetaAdsGraphError('META_ADS_RATE_LIMITED', 429);
    }
    return this.unavailable();
  }

  private account(value: unknown): MetaAccount {
    const row = this.object(value);
    const id =
      row.account_id !== undefined
        ? this.integer(row.account_id)
        : typeof row.id === 'string' && row.id.startsWith('act_')
        ? this.integer(row.id.slice(4))
        : this.integer(undefined);
    if (row.id !== undefined && row.id !== `act_${id}`)
      throw this.invalidResponse();
    if (
      typeof row.account_status !== 'number' ||
      !Number.isSafeInteger(row.account_status) ||
      row.account_status < 0
    ) {
      throw this.invalidResponse();
    }
    return {
      externalAccountId: id,
      name: this.text(row.name, 160),
      currency: this.currency(row.currency),
      timezone: this.timezone(row.timezone_name),
      accountStatus: row.account_status,
    };
  }

  private unique<T>(rows: T[], id: (row: T) => string): T[] {
    const seen = new Set<string>();
    return rows.filter((row) => {
      const key = id(row);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  private object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw this.invalidResponse();
    }
    return value as Record<string, unknown>;
  }

  private text(value: unknown, maxLength = Infinity): string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > maxLength
    ) {
      throw this.invalidResponse();
    }
    return value;
  }

  private timezone(value: unknown): string {
    const timezone = this.text(value, 64);
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      throw this.invalidResponse();
    }
    return timezone;
  }

  private token(value: unknown): string {
    const token = this.text(value);
    if (/[\s\x00-\x1f\x7f]/.test(token)) throw this.invalidResponse();
    return token;
  }

  private integer(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.trim() !== value ||
      !INTEGER.test(value)
    )
      throw this.invalidResponse();
    return value;
  }

  private nullableInteger(value: unknown): string | null {
    return value === undefined || value === null ? null : this.integer(value);
  }

  private decimal(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.trim() !== value ||
      !DECIMAL.test(value)
    )
      throw this.invalidResponse();
    return value;
  }

  private currency(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.trim() !== value ||
      !/^[A-Z]{3}$/.test(value)
    )
      throw this.invalidResponse();
    return value;
  }

  private accountId(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.trim() !== value ||
      !INTEGER.test(value)
    ) {
      throw new MetaAdsGraphError('META_ADS_INVALID_REQUEST', 400);
    }
    return value;
  }

  private validDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
      return false;
    const timestamp = Date.parse(`${value}T00:00:00.000Z`);
    return (
      Number.isFinite(timestamp) &&
      new Date(timestamp).toISOString().slice(0, 10) === value
    );
  }

  private inputString(value: unknown): void {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      /[\x00-\x1f\x7f]/.test(value)
    ) {
      throw new MetaAdsGraphError('META_ADS_INVALID_REQUEST', 400);
    }
  }

  private proof(token: string): string {
    return createHmac('sha256', this.requiredConfig('META_APP_SECRET'))
      .update(token)
      .digest('hex');
  }

  private configValue(key: string): string {
    const value = this.config.get<unknown>(key);
    return typeof value === 'string' ? value.trim() : '';
  }

  private validConfig(key: string, value: string): boolean {
    if (!value) return false;
    if (key === 'META_GRAPH_API_VERSION') return VERSION.test(value);
    if (key === 'META_APP_ID') return INTEGER.test(value);
    if (key !== 'META_REDIRECT_URI') return true;
    if (!/^https?:\/\//.test(value) || /[\x00-\x20\x7f\\?#]/.test(value))
      return false;
    try {
      const url = new URL(value);
      const loopback =
        url.hostname === 'localhost' ||
        url.hostname === '[::1]' ||
        /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
      return (
        !url.username &&
        !url.password &&
        (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
      );
    } catch {
      return false;
    }
  }

  private ensureConfigured(): void {
    if (!this.configuration().configured) throw this.notConfigured();
  }

  private notConfigured(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: 'META_ADS_NOT_CONFIGURED',
      message: 'Meta Ads is not configured',
    });
  }

  private reauthorization(): MetaAdsGraphError {
    return new MetaAdsGraphError(
      'META_ADS_REAUTHORIZATION_REQUIRED',
      401,
      true,
    );
  }

  private invalidResponse(): MetaAdsGraphError {
    return new MetaAdsGraphError('META_ADS_INVALID_RESPONSE', 502);
  }

  private unavailable(): MetaAdsGraphError {
    return new MetaAdsGraphError('META_ADS_UPSTREAM_UNAVAILABLE', 502);
  }
}
