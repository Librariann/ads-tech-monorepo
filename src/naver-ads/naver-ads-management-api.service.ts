import { Injectable } from '@nestjs/common';
import { createHmac } from 'crypto';
import { ClientRequest } from 'http';
import * as https from 'https';
import {
  NaverAdsCredentials,
  validNaverCredentials,
} from './naver-ads-credentials.service';

export interface NaverManagedCampaign {
  id: string;
  name: string;
  status: string;
  campaignType: string;
  userLock: boolean;
  dailyBudget: string | null;
}

export interface NaverManagedAdgroup {
  id: string;
  campaignId: string;
  name: string;
  status: string;
  adgroupType: string;
  userLock: boolean;
  bidAmt: string;
  pcChannelId: string | null;
  mobileChannelId: string | null;
}

export interface NaverManagedKeyword {
  id: string;
  campaignId: string;
  adgroupId: string;
  keyword: string;
  status: string;
  userLock: boolean;
  bidAmt: string;
  useGroupBidAmt: boolean;
}

export interface NaverBusinessChannel {
  id: string;
  name: string;
  type: string;
  url: string | null;
  status: string;
}

export class NaverManagementApiError extends Error {
  constructor(public readonly code: string, public readonly definite: boolean) {
    super('Naver Ads management request could not be completed');
    this.name = 'NaverManagementApiError';
  }
}

type Managed = NaverManagedCampaign | NaverManagedAdgroup | NaverManagedKeyword;
type MutationResult = {
  campaign?: NaverManagedCampaign;
  adgroup?: NaverManagedAdgroup;
  keyword?: NaverManagedKeyword;
};
type Context = MutationResult & {
  sharedBudget: boolean;
  budgetSettings: Row;
  adgroupBidSettings?: Row;
};
type Kind = 'campaign' | 'adgroup' | 'keyword';
type Row = Record<string, unknown>;

const INPUT = 'NAVER_ADS_INVALID_INPUT';
const INVALID = 'NAVER_ADS_INVALID_RESPONSE';
const UNKNOWN = 'NAVER_ADS_OPERATION_UNKNOWN';
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 2 * 1024 * 1024;
const ACTION_KEYS: Record<string, readonly string[]> = {
  create_campaign: ['name', 'dailyBudget'],
  budget_campaign: ['campaignId', 'dailyBudget'],
  create_adgroup: [
    'campaignId',
    'name',
    'bidAmt',
    'pcChannelId',
    'mobileChannelId',
  ],
  bid_adgroup: ['campaignId', 'adgroupId', 'bidAmt'],
  create_keyword: ['campaignId', 'adgroupId', 'keyword', 'bidAmt'],
  bid_keyword: ['campaignId', 'adgroupId', 'keywordId', 'bidAmt'],
};

// Official contract: naver/searchad-apidoc, gh-pages/assets/json/ncc-heroes-ncc.json.
// HMAC: master/python-sample/examples/signaturehelper.py (method + path, no query).
@Injectable()
export class NaverAdsManagementApiService {
  async campaigns(creds: NaverAdsCredentials): Promise<NaverManagedCampaign[]> {
    return this.pages(creds, '/ncc/campaigns', {}, (raw) =>
      this.parseCampaign(raw, creds),
    );
  }

  async campaign(creds: NaverAdsCredentials, id: string) {
    return (await this.readCampaign(creds, id)).campaign;
  }

  private async readCampaign(creds: NaverAdsCredentials, id: string) {
    this.inputId(id);
    const raw = this.object(
      await this.request(creds, 'GET', `/ncc/campaigns/${id}`),
    );
    const row = this.parseCampaign(raw, creds);
    this.match(row.id === id);
    const sharedBudget =
      raw.sharedBudgetId != null && raw.sharedBudgetId !== '';
    if (sharedBudget) this.responseId(raw.sharedBudgetId);
    return {
      campaign: row,
      sharedBudget,
      budgetSettings: { deliveryMethod: raw.deliveryMethod },
    };
  }

  async channels(creds: NaverAdsCredentials): Promise<NaverBusinessChannel[]> {
    // Channels have no documented cursor parameters. Never invent pagination.
    const raw = await this.request(creds, 'GET', '/ncc/channels', {
      channelTp: 'SITE',
    });
    this.match(Array.isArray(raw) && raw.length <= 1000);
    const seen = new Set<string>();
    return (raw as unknown[]).map((value) => {
      const row = this.owned(value, creds);
      const id = this.responseId(row.nccBusinessChannelId);
      this.match(!seen.has(id) && row.channelTp === 'SITE');
      seen.add(id);
      let info: Row = {};
      if (row.businessInfo !== undefined && row.businessInfo !== null) {
        this.match(
          typeof row.businessInfo === 'string' &&
            row.businessInfo.length <= MAX_BYTES,
        );
        try {
          info = this.object(JSON.parse(row.businessInfo as string));
        } catch {
          throw this.error(INVALID);
        }
      }
      return {
        id,
        name: this.text(row.name),
        type: 'SITE',
        url: this.safeUrl(row.channelKey) ?? this.safeUrl(info.site),
        status: this.text(row.status),
      };
    });
  }

  async adgroups(creds: NaverAdsCredentials, campaignId: string) {
    await this.campaign(creds, campaignId);
    return this.pages(
      creds,
      '/ncc/adgroups',
      { nccCampaignId: campaignId },
      (v) => {
        const group = this.parseAdgroup(v, creds);
        this.match(group.campaignId === campaignId);
        return group;
      },
    );
  }

  async adgroup(creds: NaverAdsCredentials, id: string) {
    const group = await this.readAdgroup(creds, id);
    await this.campaign(creds, group.campaignId);
    return group;
  }

  async keywords(creds: NaverAdsCredentials, adgroupId: string) {
    const group = await this.adgroup(creds, adgroupId);
    return this.pages(
      creds,
      '/ncc/keywords',
      { nccAdgroupId: adgroupId },
      (v) => {
        const keyword = this.parseKeyword(v, creds);
        this.match(
          keyword.adgroupId === adgroupId &&
            keyword.campaignId === group.campaignId,
        );
        return keyword;
      },
    );
  }

  async keyword(creds: NaverAdsCredentials, id: string) {
    const keyword = await this.readKeyword(creds, id);
    const group = await this.adgroup(creds, keyword.adgroupId);
    this.match(keyword.campaignId === group.campaignId);
    return keyword;
  }

  async execute(
    creds: NaverAdsCredentials,
    action: string,
    payload: Record<string, unknown>,
  ): Promise<MutationResult> {
    this.credentials(creds);
    const keys = Object.prototype.hasOwnProperty.call(ACTION_KEYS, action)
      ? ACTION_KEYS[action]
      : undefined;
    if (!keys) throw this.error(INPUT, true);
    const p = this.object(payload, true);
    if (
      Object.keys(p).length !== keys.length ||
      keys.some((key) => !Object.prototype.hasOwnProperty.call(p, key))
    )
      throw this.error(INPUT, true);

    const campaignId = keys.includes('campaignId')
      ? this.inputId(p.campaignId)
      : undefined;
    const adgroupId = keys.includes('adgroupId')
      ? this.inputId(p.adgroupId)
      : undefined;
    const keywordId = keys.includes('keywordId')
      ? this.inputId(p.keywordId)
      : undefined;
    const name = keys.includes('name') ? this.inputText(p.name) : undefined;
    const keyword = keys.includes('keyword')
      ? this.inputText(p.keyword)
      : undefined;
    const dailyBudget = keys.includes('dailyBudget')
      ? this.amount(p.dailyBudget, false)
      : undefined;
    const bidAmt = keys.includes('bidAmt')
      ? this.amount(p.bidAmt, true)
      : undefined;
    const pcChannelId = keys.includes('pcChannelId')
      ? this.inputId(p.pcChannelId)
      : undefined;
    const mobileChannelId = keys.includes('mobileChannelId')
      ? this.inputId(p.mobileChannelId)
      : undefined;

    let preserved: Row = {};
    try {
      if (campaignId) {
        const before = await this.context(
          creds,
          campaignId,
          adgroupId,
          keywordId,
        );
        this.paused(before);
        if (action === 'budget_campaign' && before.sharedBudget)
          throw this.error('NAVER_ADS_UNSUPPORTED_TYPE', true);
        preserved = this.preservedSettings(
          action,
          action === 'budget_campaign'
            ? before.budgetSettings
            : before.adgroupBidSettings,
        );
      }
      if (action === 'create_adgroup') {
        const channels = await this.channels(creds);
        if (
          ![pcChannelId, mobileChannelId].every((id) =>
            channels.some(
              (channel) => channel.id === id && channel.type === 'SITE',
            ),
          )
        )
          throw this.error('NAVER_ADS_CHANNEL_REQUIRED', true);
      }
    } catch (error) {
      throw this.error(
        error instanceof NaverManagementApiError
          ? error.code
          : 'NAVER_ADS_UNAVAILABLE',
        true,
      );
    }

    const create = action.startsWith('create_');
    const kind: Kind = action.endsWith('_campaign')
      ? 'campaign'
      : action.endsWith('_adgroup')
      ? 'adgroup'
      : 'keyword';
    const id =
      kind === 'campaign'
        ? campaignId
        : kind === 'adgroup'
        ? adgroupId
        : keywordId;
    const path = `/ncc/${
      kind === 'campaign'
        ? 'campaigns'
        : kind === 'adgroup'
        ? 'adgroups'
        : 'keywords'
    }`;
    const params: Record<string, string> = create
      ? kind === 'keyword'
        ? { nccAdgroupId: adgroupId }
        : {}
      : { fields: kind === 'campaign' ? 'budget' : 'bidAmt' };
    let body: Row;
    let expected: Partial<
      NaverManagedCampaign & NaverManagedAdgroup & NaverManagedKeyword
    >;
    if (kind === 'campaign') {
      body = {
        ...(create
          ? {
              customerId: Number(creds.customerId),
              campaignTp: 'WEB_SITE',
              name,
            }
          : { nccCampaignId: campaignId, ...preserved }),
        userLock: true,
        useDailyBudget: true,
        dailyBudget: Number(dailyBudget),
      };
      expected = { dailyBudget, ...(create ? { name } : {}) };
    } else if (kind === 'adgroup') {
      body = {
        ...(create
          ? {
              customerId: Number(creds.customerId),
              nccCampaignId: campaignId,
              adgroupType: 'WEB_SITE',
              name,
              pcChannelId,
              mobileChannelId,
            }
          : { nccAdgroupId: adgroupId, ...preserved }),
        userLock: true,
        bidAmt: Number(bidAmt),
      };
      expected = {
        campaignId,
        bidAmt,
        ...(create ? { name, pcChannelId, mobileChannelId } : {}),
      };
    } else {
      body = {
        ...(create
          ? { keyword }
          : { nccKeywordId: keywordId, nccAdgroupId: adgroupId }),
        userLock: true,
        useGroupBidAmt: false,
        bidAmt: Number(bidAmt),
      };
      expected = {
        campaignId,
        adgroupId,
        bidAmt,
        useGroupBidAmt: false,
        ...(create ? { keyword } : {}),
      };
    }

    let raw: unknown;
    try {
      raw = await this.request(
        creds,
        create ? 'POST' : 'PUT',
        create || kind === 'keyword' ? path : `${path}/${id}`,
        params,
        kind === 'keyword' ? [body] : body,
      );
    } catch (error) {
      if (error instanceof NaverManagementApiError && error.definite)
        throw error;
      throw this.error(UNKNOWN);
    }

    // From the first successful write response onward, even a 404 is ambiguous.
    try {
      if (kind === 'keyword') {
        this.match(Array.isArray(raw) && raw.length === 1);
        raw = raw[0];
      }
      const written = this.parse(kind, raw, creds);
      this.match(create || written.id === id);
      this.verify(written, expected);
      this.verifyPreserved(action, this.object(raw), preserved);
      const after = await this.context(
        creds,
        kind === 'campaign' ? written.id : campaignId,
        kind === 'adgroup' ? written.id : adgroupId,
        kind === 'keyword' ? written.id : undefined,
      );
      this.paused(after);
      if (kind === 'campaign') this.match(!after.sharedBudget);
      const verified = after[kind];
      this.match(verified?.id === written.id);
      this.verify(verified, expected);
      this.verifyPreserved(
        action,
        action === 'budget_campaign'
          ? after.budgetSettings
          : after.adgroupBidSettings,
        preserved,
      );
      return { [kind]: verified };
    } catch {
      throw this.error(UNKNOWN);
    }
  }

  private async context(
    creds: NaverAdsCredentials,
    campaignId: string,
    adgroupId?: string,
    keywordId?: string,
  ): Promise<Context> {
    const { campaign, sharedBudget, budgetSettings } = await this.readCampaign(
      creds,
      campaignId,
    );
    const groupSnapshot = adgroupId
      ? await this.readAdgroupSnapshot(creds, adgroupId)
      : undefined;
    const adgroup = groupSnapshot?.adgroup;
    if (adgroup) this.match(adgroup.campaignId === campaign.id);
    const keyword = keywordId
      ? await this.readKeyword(creds, keywordId)
      : undefined;
    if (keyword)
      this.match(
        keyword.campaignId === campaign.id && keyword.adgroupId === adgroup?.id,
      );
    return {
      campaign,
      adgroup,
      keyword,
      sharedBudget,
      budgetSettings,
      adgroupBidSettings: groupSnapshot?.bidSettings,
    };
  }

  private paused(context: Context) {
    const rows = [context.campaign, context.adgroup, context.keyword].filter(
      (row): row is Managed => !!row,
    );
    if (
      context.campaign?.campaignType !== 'WEB_SITE' ||
      (context.adgroup && context.adgroup.adgroupType !== 'WEB_SITE')
    )
      throw this.error('NAVER_ADS_UNSUPPORTED_TYPE', true);
    if (rows.some((row) => !row.userLock || row.status === 'DELETED'))
      throw this.error('NAVER_ADS_PAUSED_REQUIRED', true);
  }

  private verify(row: Managed, expected: Row) {
    this.match(row.userLock === true && row.status !== 'DELETED');
    if ('campaignType' in row) this.match(row.campaignType === 'WEB_SITE');
    if ('adgroupType' in row) this.match(row.adgroupType === 'WEB_SITE');
    for (const [key, value] of Object.entries(expected))
      this.match((row as unknown as Row)[key] === value);
  }

  private async readAdgroup(creds: NaverAdsCredentials, id: string) {
    return (await this.readAdgroupSnapshot(creds, id)).adgroup;
  }

  private async readAdgroupSnapshot(creds: NaverAdsCredentials, id: string) {
    this.inputId(id);
    const raw = this.object(
      await this.request(creds, 'GET', `/ncc/adgroups/${id}`),
    );
    const row = this.parseAdgroup(raw, creds);
    this.match(row.id === id);
    return {
      adgroup: row,
      bidSettings: {
        useCntsNetworkBidAmt: raw.useCntsNetworkBidAmt,
        contentsNetworkBidAmt: raw.contentsNetworkBidAmt,
      },
    };
  }

  private preservedSettings(action: string, raw: Row = {}): Row {
    // Field selectors may group related settings. Never rely on omission defaults.
    if (action === 'budget_campaign') {
      this.match(
        ['STANDARD', 'ACCELERATED'].includes(raw.deliveryMethod as string),
      );
      return { deliveryMethod: raw.deliveryMethod };
    }
    if (action === 'bid_adgroup') {
      const useCntsNetworkBidAmt = this.boolean(raw.useCntsNetworkBidAmt);
      const amount = this.integer(raw.contentsNetworkBidAmt);
      this.match(
        BigInt(amount) >= BigInt(70) && BigInt(amount) <= BigInt(100000),
      );
      return { useCntsNetworkBidAmt, contentsNetworkBidAmt: Number(amount) };
    }
    return {};
  }

  private verifyPreserved(action: string, raw: Row, expected: Row) {
    if (!Object.keys(expected).length) return;
    const actual = this.preservedSettings(action, raw);
    for (const [key, value] of Object.entries(expected))
      this.match(actual[key] === value);
  }

  private async readKeyword(creds: NaverAdsCredentials, id: string) {
    this.inputId(id);
    const row = this.parseKeyword(
      await this.request(creds, 'GET', `/ncc/keywords/${id}`),
      creds,
    );
    this.match(row.id === id);
    return row;
  }

  private parse(kind: Kind, raw: unknown, creds: NaverAdsCredentials): Managed {
    return kind === 'campaign'
      ? this.parseCampaign(raw, creds)
      : kind === 'adgroup'
      ? this.parseAdgroup(raw, creds)
      : this.parseKeyword(raw, creds);
  }

  private parseCampaign(
    raw: unknown,
    creds: NaverAdsCredentials,
  ): NaverManagedCampaign {
    const row = this.owned(raw, creds);
    this.match(typeof row.useDailyBudget === 'boolean');
    return {
      id: this.responseId(row.nccCampaignId),
      name: this.text(row.name),
      status: this.text(row.status),
      campaignType: this.text(row.campaignTp),
      userLock: this.boolean(row.userLock),
      dailyBudget: row.useDailyBudget ? this.integer(row.dailyBudget) : null,
    };
  }

  private parseAdgroup(
    raw: unknown,
    creds: NaverAdsCredentials,
  ): NaverManagedAdgroup {
    const row = this.owned(raw, creds);
    return {
      id: this.responseId(row.nccAdgroupId),
      campaignId: this.responseId(row.nccCampaignId),
      name: this.text(row.name),
      status: this.text(row.status),
      adgroupType: this.text(row.adgroupType),
      userLock: this.boolean(row.userLock),
      bidAmt: this.integer(row.bidAmt),
      pcChannelId:
        row.pcChannelId == null ? null : this.responseId(row.pcChannelId),
      mobileChannelId:
        row.mobileChannelId == null
          ? null
          : this.responseId(row.mobileChannelId),
    };
  }

  private parseKeyword(
    raw: unknown,
    creds: NaverAdsCredentials,
  ): NaverManagedKeyword {
    const row = this.owned(raw, creds);
    return {
      id: this.responseId(row.nccKeywordId),
      campaignId: this.responseId(row.nccCampaignId),
      adgroupId: this.responseId(row.nccAdgroupId),
      keyword: this.text(row.keyword),
      status: this.text(row.status),
      userLock: this.boolean(row.userLock),
      bidAmt: this.integer(row.bidAmt),
      useGroupBidAmt: this.boolean(row.useGroupBidAmt),
    };
  }

  private async pages<T extends { id: string }>(
    creds: NaverAdsCredentials,
    path: string,
    params: Record<string, string>,
    parse: (raw: unknown) => T,
  ): Promise<T[]> {
    const rows: T[] = [];
    const seen = new Set<string>();
    let cursor: string;
    for (let page = 0; page < 11; page++) {
      const raw = await this.request(creds, 'GET', path, {
        ...params,
        recordSize: '100',
        selector: 'NEXT',
        ...(cursor ? { baseSearchId: cursor } : {}),
      });
      this.match(Array.isArray(raw) && raw.length <= 100);
      for (const value of raw as unknown[]) {
        const row = parse(value);
        this.match(!seen.has(row.id) && rows.length < 1000);
        seen.add(row.id);
        rows.push(row);
      }
      if ((raw as unknown[]).length < 100) return rows;
      cursor = rows[rows.length - 1].id;
    }
    throw this.error(INVALID);
  }

  private request(
    creds: NaverAdsCredentials,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    params: Record<string, string> = {},
    body?: Row | Row[],
  ): Promise<unknown> {
    this.credentials(creds);
    const timestamp = String(Date.now());
    const signature = createHmac('sha256', creds.secretKey)
      .update(`${timestamp}.${method}.${path}`, 'utf8')
      .digest('base64');
    const data =
      body === undefined
        ? undefined
        : Buffer.from(JSON.stringify(body), 'utf8');
    const query = new URLSearchParams(params).toString();
    return new Promise((resolve, reject) => {
      let request: ClientRequest | undefined;
      let finished = false;
      const fail = (error = this.error('NAVER_ADS_UNAVAILABLE')) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(error);
        request?.destroy();
      };
      const timer = setTimeout(() => fail(), TIMEOUT_MS);
      try {
        request = https.request(
          {
            protocol: 'https:',
            hostname: 'api.searchad.naver.com',
            port: 443,
            rejectUnauthorized: true,
            method,
            path: path + (query ? `?${query}` : ''),
            headers: {
              Accept: 'application/json',
              'Accept-Encoding': 'identity',
              'X-Timestamp': timestamp,
              'X-API-KEY': creds.apiKey,
              'X-Customer': creds.customerId,
              'X-Signature': signature,
              ...(data
                ? {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Length': data.length,
                  }
                : {}),
            },
          },
          (response) => {
            response.on('error', () => fail());
            response.on('aborted', () => fail());
            response.on('close', () => {
              if (!finished) fail();
            });
            const status = response.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              fail(
                this.error(
                  status === 429
                    ? 'NAVER_ADS_RATE_LIMITED'
                    : 'NAVER_ADS_REJECTED',
                  [400, 401, 403, 404].includes(status),
                ),
              );
              response.destroy();
              return;
            }
            if (
              response.headers['content-encoding'] &&
              response.headers['content-encoding'] !== 'identity'
            ) {
              fail(this.error(INVALID));
              response.destroy();
              return;
            }
            let size = 0;
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => {
              if (finished) return;
              size += chunk.length;
              if (size > MAX_BYTES) {
                fail(this.error(INVALID));
                response.destroy();
              } else chunks.push(chunk);
            });
            response.on('end', () => {
              if (finished) return;
              try {
                const parsed: unknown = JSON.parse(
                  Buffer.concat(chunks).toString('utf8'),
                );
                finished = true;
                clearTimeout(timer);
                resolve(parsed);
              } catch {
                fail(this.error(INVALID));
              }
            });
          },
        );
        request.on('error', () => fail());
        request.end(data);
      } catch {
        fail();
      }
    });
  }

  private owned(value: unknown, creds: NaverAdsCredentials): Row {
    const row = this.object(value);
    this.match(this.integer(row.customerId) === creds.customerId);
    // Embedded keyword registration failures are not authoritative write rejection.
    this.match(row.resultStatus === undefined || row.resultStatus === null);
    return row;
  }

  private object(value: unknown, input = false): Row {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw this.error(input ? INPUT : INVALID, input);
    return value as Row;
  }

  private credentials(creds: NaverAdsCredentials) {
    if (!validNaverCredentials(creds)) throw this.error(INPUT, true);
  }

  private inputId(value: unknown): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value))
      throw this.error(INPUT, true);
    return value;
  }

  private responseId(value: unknown): string {
    try {
      return this.inputId(value);
    } catch {
      throw this.error(INVALID);
    }
  }

  private inputText(value: unknown): string {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > 500 ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      throw this.error(INPUT, true);
    return value;
  }

  private text(value: unknown): string {
    try {
      return this.inputText(value);
    } catch {
      throw this.error(INVALID);
    }
  }

  private integer(value: unknown): string {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      return String(value);
    if (typeof value === 'string' && /^\d{1,30}$/.test(value))
      return BigInt(value).toString();
    throw this.error(INVALID);
  }

  private amount(value: unknown, bid: boolean): string {
    if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value))
      throw this.error(INPUT, true);
    const integer = BigInt(value);
    if (
      integer < BigInt(70) ||
      integer > BigInt(bid ? 100000 : 1000000000) ||
      (bid && integer % BigInt(10) !== BigInt(0))
    )
      throw this.error(INPUT, true);
    // Only range-checked integers are converted to JSON numbers by execute().
    return value;
  }

  private boolean(value: unknown): boolean {
    this.match(typeof value === 'boolean');
    return value as boolean;
  }

  private safeUrl(value: unknown): string | null {
    if (
      typeof value !== 'string' ||
      value.length > 2048 ||
      /[\x00-\x20\x7f]/.test(value)
    )
      return null;
    try {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password
        ? url.href
        : null;
    } catch {
      return null;
    }
  }

  private match(condition: unknown): asserts condition {
    if (!condition) throw this.error(INVALID);
  }

  private error(code: string, definite = false) {
    return new NaverManagementApiError(code, definite);
  }
}
