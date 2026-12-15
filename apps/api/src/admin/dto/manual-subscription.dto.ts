import {
  IsDateString,
  IsNotEmpty,
  IsString,
  IsUUID,
  Length,
} from 'class-validator';

export class GrantManualSubscriptionDto {
  @IsString()
  @IsNotEmpty()
  @Length(1, 50)
  planCode: string;

  @IsDateString()
  endsAt: string;

  @IsString()
  @IsNotEmpty()
  @Length(10, 500)
  reason: string;

  @IsUUID()
  requestId: string;
}

export class RevokeManualSubscriptionDto {
  @IsString()
  @IsNotEmpty()
  @Length(10, 500)
  reason: string;

  @IsUUID()
  requestId: string;
}
