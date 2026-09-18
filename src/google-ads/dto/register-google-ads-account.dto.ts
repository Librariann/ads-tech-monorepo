import { IsOptional, IsString, Matches } from 'class-validator';

export class RegisterGoogleAdsAccountDto {
  @IsString()
  @Matches(/^[1-9]\d*$/)
  connectionId: string;

  @IsString()
  @Matches(/^\d{10}$/)
  customerId: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{10}$/)
  loginCustomerId?: string;
}
