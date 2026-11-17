import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

export class PreparePaymentDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-z][a-z0-9_-]*$/)
  @Length(1, 50)
  planCode: string;

  @IsString()
  @IsNotEmpty()
  @Length(16, 100)
  idempotencyKey: string;
}
