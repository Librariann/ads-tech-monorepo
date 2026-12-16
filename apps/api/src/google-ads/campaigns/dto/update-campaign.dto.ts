import {
  IsBoolean,
  IsString,
  IsUUID,
  Matches,
  Validate,
} from 'class-validator';
import { SearchAdConstraint } from './create-campaign.dto';
import { SearchAdInput } from '../search-ad-input';
export class UpdateGoogleAdsCampaignDto {
  @IsUUID('4') requestId: string;
  @IsString() @Matches(/^[a-f0-9]{64}$/) version: string;
  @Validate(SearchAdConstraint) searchAd: SearchAdInput;
  @IsBoolean() keywordRemovalConsent: boolean;
}
