import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GoogleAdsCallbackDto } from './google-ads-callback.dto';

describe('Google Ads callback query validation', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const metadata = { type: 'query' as const, metatype: GoogleAdsCallbackDto };

  it('accepts the metadata Google sends with a successful authorization', async () => {
    const query = {
      state: 'one-time-state',
      code: 'authorization-code',
      iss: 'https://accounts.google.com',
      scope: 'openid https://www.googleapis.com/auth/adwords',
      authuser: '0',
      prompt: 'consent',
    };
    await expect(pipe.transform(query, metadata)).resolves.toEqual(query);
  });

  it('rejects duplicate state parameters parsed as an array', async () => {
    await expect(
      pipe.transform({ state: ['first', 'second'], code: 'code' }, metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires state even for an authorization denial', async () => {
    await expect(
      pipe.transform({ error: 'access_denied' }, metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
