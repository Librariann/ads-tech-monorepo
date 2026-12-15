import {
  BadGatewayException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AdAccount } from '../database/entities/advertising.entity';
import { AdAccountStatus, AdPlatform } from '../database/entities/enums';
import { googleAdsReportPeriod } from '../google-ads/google-ads-report-metrics';
import { MetaAdsGraphService } from './meta-ads-graph.service';
import { MetaAdsOAuthService } from './meta-ads-oauth.service';
import { MetaAdsReportQueryDto } from './meta-ads.dto';

@Injectable()
export class MetaAdsReportingService {
  constructor(
    private readonly graph: MetaAdsGraphService,
    private readonly oauth: MetaAdsOAuthService,
    @InjectRepository(AdAccount)
    private readonly accounts: Repository<AdAccount>,
  ) {}

  async getReport(workspaceId: string, query: MetaAdsReportQueryDto) {
    const account = await this.accounts.findOne({
      where: {
        id: query.accountId,
        workspaceId,
        platform: AdPlatform.META_ADS,
        status: AdAccountStatus.ACTIVE,
      },
    });
    if (!account)
      throw new NotFoundException('Registered Meta account not found');
    return this.oauth.withAccessToken(
      workspaceId,
      account.connectionId,
      async (token) => {
        const live = await this.graph.getAccount(
          token,
          account.externalAccountId,
        );
        if (
          live.externalAccountId !== account.externalAccountId ||
          live.currency !== account.currency
        )
          this.invalidReport();
        const period = googleAdsReportPeriod(query, live.timezone);
        const campaigns = await this.graph.campaigns(
          token,
          account.externalAccountId,
        );
        const campaignRows = await this.graph.insights(
          token,
          account.externalAccountId,
          period.dateFrom,
          period.dateTo,
          'campaign',
        );
        const accountRows = await this.graph.insights(
          token,
          account.externalAccountId,
          period.dateFrom,
          period.dateTo,
          'account',
        );
        if (accountRows.length > 1) this.invalidReport();
        const metrics = new Map<string, (typeof campaignRows)[number]>();
        for (const row of [...campaignRows, ...accountRows]) {
          if (row.currency && row.currency !== live.currency)
            this.invalidReport();
        }
        for (const row of campaignRows) {
          if (!row.campaignId || metrics.has(row.campaignId))
            this.invalidReport();
          metrics.set(row.campaignId, row);
        }
        // Campaign listing is not date-filtered: paused and zero-delivery campaigns remain visible.
        // Reach must come from account-level insights; adding campaign reach double-counts people.
        const zero = () => ({
          impressions: '0',
          clicks: '0',
          spend: '0',
          reach: null as string | null,
        });
        const picked = (row: (typeof campaignRows)[number]) => ({
          impressions: row.impressions,
          clicks: row.clicks,
          spend: row.spend,
          reach: row.reach,
        });
        const byId = new Map(
          campaigns.map((campaign) => [campaign.id, campaign]),
        );
        if (
          byId.size !== campaigns.length ||
          campaignRows.some((row) => !byId.has(row.campaignId))
        )
          this.invalidReport();
        if (
          !accountRows.length &&
          campaignRows.some(
            (row) =>
              row.impressions !== '0' ||
              row.clicks !== '0' ||
              Number(row.spend) !== 0,
          )
        )
          this.invalidReport();
        return {
          platform: 'meta',
          account: {
            id: account.id,
            externalAccountId: account.externalAccountId,
            name: live.name,
            currency: live.currency,
            timezone: live.timezone,
          },
          dateFrom: period.dateFrom,
          dateTo: period.dateTo,
          fetchedAt: new Date().toISOString(),
          campaigns: campaigns.map((campaign) => ({
            ...campaign,
            metrics: metrics.has(campaign.id)
              ? picked(metrics.get(campaign.id))
              : zero(),
          })),
          totals: accountRows.length ? picked(accountRows[0]) : zero(),
        };
      },
    );
  }

  private invalidReport(): never {
    throw new BadGatewayException({
      code: 'META_ADS_INVALID_REPORT',
      message: 'Meta returned incomplete report data',
    });
  }
}
