import {
  IsBoolean,
  IsISO8601,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Length,
} from 'class-validator';

export class ConfirmPaymentDto {
  @IsString()
  @IsNotEmpty()
  @Length(16, 100)
  idempotencyKey: string;

  @IsString()
  @IsNotEmpty()
  @Length(1, 100)
  orderId: string;

  @IsIn(['success', 'pending', 'failed', 'cancelled'])
  status: 'success' | 'pending' | 'failed' | 'cancelled';

  @IsInt()
  @IsPositive()
  amount: number;

  @IsBoolean()
  testMode: boolean;

  @IsString()
  @IsNotEmpty()
  method: string;

  @IsOptional()
  @IsString()
  paymentId?: string;

  @IsOptional()
  @IsISO8601()
  approvedAt?: string;

  @IsOptional()
  @IsString()
  code?: string;

  @IsOptional()
  @IsString()
  message?: string;

  @IsOptional()
  @IsString()
  reason?: string;
}
