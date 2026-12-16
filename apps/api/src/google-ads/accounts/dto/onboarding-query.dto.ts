import { IsOptional, IsString, Matches } from 'class-validator';

export class GoogleAdsOnboardingQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d*$/)
  connectionId?: string;
}
