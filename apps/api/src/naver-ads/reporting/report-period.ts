import { BadRequestException } from '@nestjs/common';
import { reportPeriod } from '../../ads/reporting/report-period';
import type { NaverAdsReportQueryDto } from '../naver-ads.dto';

export function naverReportPeriod(
  input: Pick<NaverAdsReportQueryDto, 'dateFrom' | 'dateTo'>,
  now = new Date(),
) {
  try {
    const { dateFrom, dateTo } = reportPeriod(input, {
      timeZone: 'Asia/Seoul',
      now,
      maxDays: 31,
      allowFuture: false,
    });
    return { dateFrom, dateTo };
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    throw new BadRequestException(
      'Select a valid Naver reporting period of at most 31 days',
    );
  }
}
