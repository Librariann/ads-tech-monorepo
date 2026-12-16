import { IsOptional, IsString } from 'class-validator';

export class GoogleAdsCallbackDto {
  @IsOptional()
  @IsString()
  code?: string;

  @IsString()
  state: string;

  @IsOptional()
  @IsString()
  error?: string;

  // Google includes these fields alongside the authorization code.
  // Identity and granted scopes are taken from the token exchange, not this query.
  @IsOptional()
  @IsString()
  iss?: string;

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  authuser?: string;

  @IsOptional()
  @IsString()
  prompt?: string;

  @IsOptional()
  @IsString()
  hd?: string;

  @IsOptional()
  @IsString()
  error_description?: string;

  @IsOptional()
  @IsString()
  error_uri?: string;
}
