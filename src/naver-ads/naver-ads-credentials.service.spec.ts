import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { NaverAdsCredentialsService } from './naver-ads-credentials.service';

describe('NaverAdsCredentialsService', () => {
  const credentials = {
    customerId: '123',
    apiKey: 'fixture-key',
    secretKey: 'fixture-secret',
  };
  const service = () =>
    new NaverAdsCredentialsService(
      new ConfigService({
        NAVER_ADS_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      }),
    );
  it('encrypts a bundle using randomized authenticated encryption bound to its tenant and customer', () => {
    const vault = service();
    const ciphertext = vault.encrypt('1', credentials);
    expect(ciphertext).not.toContain(credentials.secretKey);
    expect(ciphertext).not.toContain(credentials.apiKey);
    expect(vault.encrypt('1', credentials)).not.toBe(ciphertext);
    expect(vault.decrypt('1', '123', ciphertext)).toEqual(credentials);
    expect(() => vault.decrypt('2', '123', ciphertext)).toThrow();
    expect(() => vault.decrypt('1', '124', ciphertext)).toThrow();
    expect(() => service().decrypt('1', '123', ciphertext)).toThrow();
    const parts = ciphertext.split(':');
    parts[2] = randomBytes(16).toString('base64url');
    expect(() => vault.decrypt('1', '123', parts.join(':'))).toThrow();
  });
  it.each(['', 'insecure', Buffer.alloc(31).toString('base64')])(
    'fails closed without a dedicated valid key',
    (key) => {
      const vault = new NaverAdsCredentialsService(
        new ConfigService({ NAVER_ADS_TOKEN_ENCRYPTION_KEY: key }),
      );
      expect(vault.configured()).toBe(false);
      expect(() => vault.encrypt('1', credentials)).toThrow(
        'Naver Ads encryption is not configured',
      );
    },
  );
});
