import { Transform } from 'class-transformer';
import {
  IsString,
  IsUUID,
  Length,
  Matches,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import {
  normalizeSearchAd,
  SearchAdInput,
} from '../google-ads-search-ad-input';

@ValidatorConstraint({ name: 'searchAd', async: false })
export class SearchAdConstraint implements ValidatorConstraintInterface {
  validate(value: unknown) {
    return normalizeSearchAd(value) !== null;
  }
  defaultMessage() {
    return 'searchAd must contain valid ad group, bid, HTTPS URL, unique headlines/descriptions and keywords';
  }
}

export class CreateGoogleAdsCampaignDto {
  @IsUUID('4') requestId: string;
  @IsString()
  @Matches(/^[1-9]\d{0,18}$/)
  accountId: string;
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 128)
  @Matches(/^[^\u0000-\u001f\u007f]+$/)
  name: string;
  @IsString()
  @Matches(/^(?:[1-9]\d{0,11}|1000000000000)$/)
  dailyBudgetMicros: string;

  @ValidateIf((_object, value) => value !== undefined)
  @Validate(SearchAdConstraint)
  searchAd?: SearchAdInput;
}
