import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class RegisterMetaAdsAccountDto {
  @IsString()
  @Matches(/^[1-9]\d{0,18}$/)
  connectionId: string;

  @IsString()
  @Matches(/^[1-9]\d{0,39}$/)
  externalAccountId: string;
}

export class MetaAdsReportQueryDto {
  @IsString()
  @Matches(/^[1-9]\d{0,18}$/)
  accountId: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateFrom?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateTo?: string;
}

export class MetaAdsCallbackDto {
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  state: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  error?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  error_reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  error_description?: string;
}
