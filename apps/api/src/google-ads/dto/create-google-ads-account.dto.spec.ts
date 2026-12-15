import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { creationRequestHash } from '../google-ads-account-creation.service';
import {
  CreateGoogleAdsAccountDto,
  InvitationConsentDto,
} from './create-google-ads-account.dto';

const creationInput = {
  requestId: '51e6be80-f058-46fe-a281-c9444ec9be38',
  name: 'Advertiser',
  currencyCode: 'KRW',
  timeZone: 'Asia/Seoul',
  invitationEmail: 'admin@example.com',
  invitationConsent: true as const,
};

describe('Google Ads account creation validation', () => {
  it('trims the name and email and produces a stable hash independent of request ID/property order', async () => {
    const dto = plainToInstance(CreateGoogleAdsAccountDto, {
      ...creationInput,
      name: ' Advertiser ',
      invitationEmail: ' admin@example.com ',
    });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.name).toBe('Advertiser');
    expect(dto.invitationEmail).toBe('admin@example.com');
    expect(creationRequestHash(dto)).toBe(
      creationRequestHash({ ...creationInput, requestId: 'different' }),
    );
    expect(creationRequestHash(dto)).not.toBe(
      creationRequestHash({
        ...creationInput,
        invitationEmail: 'other@example.com',
      }),
    );
  });

  it.each([
    { requestId: 'not-a-uuid' },
    { name: '   ' },
    { name: 'x'.repeat(161) },
    { currencyCode: 'EUR' },
    { timeZone: 'Europe/London' },
    { timeZone: 'Bad/Zone' },
    { invitationEmail: 'not-an-email' },
    { invitationConsent: false },
    { invitationConsent: 'true' },
    { invitationConsent: undefined },
  ])('rejects invalid fields %j', async (fields) => {
    expect(
      (
        await validate(
          plainToInstance(CreateGoogleAdsAccountDto, {
            ...creationInput,
            ...fields,
          }),
        )
      ).length,
    ).toBeGreaterThan(0);
  });

  it.each(['Asia/Seoul', 'Asia/Tokyo', 'America/New_York', 'UTC'])(
    'accepts IANA timezone %s',
    async (timeZone) => {
      expect(
        await validate(
          plainToInstance(CreateGoogleAdsAccountDto, {
            ...creationInput,
            timeZone,
          }),
        ),
      ).toHaveLength(0);
    },
  );

  it('requires new explicit consent for invitation retry', async () => {
    expect(
      await validate(plainToInstance(InvitationConsentDto, {})),
    ).not.toHaveLength(0);
    expect(
      await validate(
        plainToInstance(InvitationConsentDto, { invitationConsent: true }),
      ),
    ).toHaveLength(0);
  });
});
