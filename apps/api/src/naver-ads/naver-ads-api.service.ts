import { HttpException, Injectable } from '@nestjs/common';
import { createHmac } from 'crypto';
import { ClientRequest } from 'http';
import * as https from 'https';
import {
  NaverAdsCredentials,
  validNaverCredentials,
} from './naver-ads-credentials.service';

export interface NaverCampaign {
  id: string;
  name: string;
  status: string;
  campaignType: string;
  dailyBudget: string | null;
}
export interface NaverMetrics {
  impressions: string;
  clicks: string;
  cost: string;
}

export function naverAdsFailure(code = 'NAVER_ADS_UNAVAILABLE', status = 502) {
  return new HttpException(
    { code, message: 'Naver Ads request could not be completed' },
    status,
  );
}

@Injectable()
export class NaverAdsApiService {
  async campaigns(
    credentials: NaverAdsCredentials,
    deadline = Date.now() + 30_000,
  ): Promise<NaverCampaign[]> {
    const campaigns: NaverCampaign[] = [];
    const seen = new Set<string>();
    let baseSearchId: string | undefined;
    for (let page = 0; page < 11; page++) {
      const raw = await this.get(
        '/ncc/campaigns',
        credentials,
        {
          recordSize: '100',
          selector: 'NEXT',
          ...(baseSearchId ? { baseSearchId } : {}),
        },
        deadline,
      );
      if (!Array.isArray(raw) || raw.length > 100) throw naverAdsFailure();
      for (const value of raw) {
        const row = this.object(value);
        if (
          typeof row.nccCampaignId !== 'string' ||
          !/^[A-Za-z0-9_-]{1,100}$/.test(row.nccCampaignId) ||
          seen.has(row.nccCampaignId) ||
          typeof row.name !== 'string' ||
          row.name.length > 500 ||
          typeof row.status !== 'string' ||
          typeof row.campaignTp !== 'string'
        )
          throw naverAdsFailure();
        // A customer mismatch must never be accepted as another workspace's data.
        if (
          row.customerId !== undefined &&
          this.integer(row.customerId) !== credentials.customerId
        )
          throw naverAdsFailure();
        seen.add(row.nccCampaignId);
        campaigns.push({
          id: row.nccCampaignId,
          name: row.name,
          status: row.status,
          campaignType: row.campaignTp,
          dailyBudget:
            row.useDailyBudget === true ? this.integer(row.dailyBudget) : null,
        });
      }
      if (campaigns.length > 1000) throw naverAdsFailure();
      if (raw.length < 100) return campaigns;
      baseSearchId = campaigns[campaigns.length - 1].id;
    }
    throw naverAdsFailure();
  }

  async metrics(
    credentials: NaverAdsCredentials,
    ids: string[],
    dateFrom: string,
    dateTo: string,
    deadline = Date.now() + 30_000,
  ): Promise<Map<string, NaverMetrics>> {
    const result = new Map<string, NaverMetrics>();
    if (
      ids.length > 1000 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !/^[A-Za-z0-9_-]{1,100}$/.test(id))
    )
      throw naverAdsFailure();
    for (let offset = 0; offset < ids.length; offset += 50) {
      const batch = ids.slice(offset, offset + 50);
      const body = this.object(
        await this.get(
          '/stats',
          credentials,
          {
            ids: batch.join(','),
            fields: JSON.stringify(['impCnt', 'clkCnt', 'salesAmt']),
            timeRange: JSON.stringify({ since: dateFrom, until: dateTo }),
            timeIncrement: 'allDays',
          },
          deadline,
        ),
      );
      if (!Array.isArray(body.data)) throw naverAdsFailure();
      for (const value of body.data) {
        const row = this.object(value);
        if (
          typeof row.id !== 'string' ||
          !batch.includes(row.id) ||
          result.has(row.id)
        )
          throw naverAdsFailure();
        result.set(row.id, {
          impressions: this.integer(row.impCnt),
          clicks: this.integer(row.clkCnt),
          cost: this.integer(row.salesAmt),
        });
      }
    }
    return result;
  }

  // Reporting stays GET-only. Paused writes use the separate journaled management service.
  private get(
    path: '/ncc/campaigns' | '/stats',
    credentials: NaverAdsCredentials,
    params: Record<string, string>,
    deadline: number,
  ): Promise<unknown> {
    if (!validNaverCredentials(credentials))
      throw naverAdsFailure('NAVER_ADS_AUTH_FAILED', 400);
    const remaining = Math.min(15_000, deadline - Date.now());
    if (remaining <= 0) throw naverAdsFailure();
    const timestamp = String(Date.now());
    const signature = createHmac('sha256', credentials.secretKey)
      .update(`${timestamp}.GET.${path}`)
      .digest('base64');
    return new Promise((resolve, reject) => {
      let request: ClientRequest | undefined;
      let finished = false;
      const fail = (error = naverAdsFailure()) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(error);
        request?.destroy();
      };
      const timer = setTimeout(() => fail(), remaining);
      try {
        request = https.request(
          {
            protocol: 'https:',
            hostname: 'api.searchad.naver.com',
            port: 443,
            rejectUnauthorized: true,
            method: 'GET',
            path: `${path}?${new URLSearchParams(params)}`,
            headers: {
              Accept: 'application/json',
              'Accept-Encoding': 'identity',
              'X-Timestamp': timestamp,
              'X-API-KEY': credentials.apiKey,
              'X-Customer': credentials.customerId,
              'X-Signature': signature,
            },
          },
          (response) => {
            response.on('error', () => fail());
            response.on('aborted', () => fail());
            const status = response.statusCode;
            if (status !== 200) {
              // Do not parse/forward provider errors: they may echo credentials or request headers.
              response.resume();
              return fail(
                status === 401 || status === 403
                  ? naverAdsFailure('NAVER_ADS_AUTH_FAILED', 400)
                  : status === 429
                  ? naverAdsFailure('NAVER_ADS_RATE_LIMITED', 429)
                  : naverAdsFailure(),
              );
            }
            let size = 0;
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > 2 * 1024 * 1024) {
                fail();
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
                fail();
              }
            });
          },
        );
        request.on('error', () => fail());
        request.end();
      } catch {
        fail();
      }
    });
  }

  private object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw naverAdsFailure();
    return value as Record<string, unknown>;
  }

  private integer(value: unknown): string {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
      return String(value);
    if (typeof value === 'string' && /^\d{1,30}$/.test(value))
      return BigInt(value).toString();
    throw naverAdsFailure();
  }
}
