import { Transform } from 'class-transformer';
import {
  Equals,
  IsEmail,
  IsIn,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';

export class InvitationConsentDto {
  @Equals(true)
  invitationConsent: true;
}

export class CreateGoogleAdsAccountDto extends InvitationConsentDto {
  @IsUUID()
  requestId: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 160)
  name: string;

  @IsIn(['KRW', 'USD', 'JPY'])
  currencyCode: string;

  @IsIn(['Asia/Seoul', 'Asia/Tokyo', 'America/New_York', 'UTC'])
  timeZone: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  @MaxLength(320)
  invitationEmail: string;
}
