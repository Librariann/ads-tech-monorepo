import { IsString, IsUUID, Matches, Validate } from 'class-validator';
import { SearchAdConstraint } from '../../campaigns/dto/create-campaign.dto';
import { SearchAdInput } from '../../campaigns/search-ad-input';

export class CreateGoogleAdsAdGroupDto {
  @IsUUID('4') requestId: string;
  @IsString() @Matches(/^[a-f0-9]{64}$(?![\s\S])/) version: string;
  @Validate(SearchAdConstraint) searchAd: SearchAdInput;
}
