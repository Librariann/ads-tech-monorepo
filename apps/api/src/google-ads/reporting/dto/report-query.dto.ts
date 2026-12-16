import { IsOptional, IsString, Matches } from 'class-validator';
import { ReportDatesDto } from '../../../ads/reporting/report-dates.dto';

export class GoogleAdsReportQueryDto extends ReportDatesDto {
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d*$/)
  accountId?: string;
}
