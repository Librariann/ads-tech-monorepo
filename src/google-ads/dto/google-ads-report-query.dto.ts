import { IsOptional, IsString, Matches } from 'class-validator';

export class GoogleAdsReportQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateFrom?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateTo?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d*$/)
  accountId?: string;
}
