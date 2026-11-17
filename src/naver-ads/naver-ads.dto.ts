import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RegisterNaverAdsAccountDto {
  @IsString()
  @Matches(/^[1-9]\d{0,14}$/)
  customerId: string;

  @IsString()
  @MinLength(1)
  @MaxLength(160)
  @Matches(/\S/)
  name: string;

  @IsString()
  @Matches(/^[\x21-\x7e]{1,512}$/)
  apiKey: string;

  @IsString()
  @Matches(/^[\x21-\x7e]{1,512}$/)
  secretKey: string;
}

export class NaverAdsReportQueryDto {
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
