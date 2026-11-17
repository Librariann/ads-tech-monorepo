import { ServiceUnavailableException } from '@nestjs/common';
import { MetaAdsTokenService } from './meta-ads-token.service';

describe('MetaAdsTokenService', () => {
  const config = { get: jest.fn() };
  const key = Buffer.alloc(32, 7).toString('base64');
  let service: MetaAdsTokenService;

  beforeEach(() => {
    jest.resetAllMocks();
    config.get.mockReturnValue(key);
    service = new MetaAdsTokenService(config as never);
  });

  it('encrypts with randomized authenticated ciphertext and round-trips exactly', () => {
    const token = 'private-meta-access-token';
    const first = service.encrypt(token);
    const second = service.encrypt(token);
    expect(first).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(first).not.toContain(token);
    expect(second).not.toBe(first);
    expect(service.decrypt(first)).toBe(token);
    expect(service.decrypt(second)).toBe(token);
    expect(service.configured()).toBe(true);
  });

  it.each([
    undefined,
    '',
    'secret',
    Buffer.alloc(31).toString('base64'),
    Buffer.alloc(33).toString('base64'),
  ])('fails closed for invalid encryption configuration %j', (value) => {
    config.get.mockReturnValue(value ?? '');
    expect(service.configured()).toBe(false);
    expect(() => service.encrypt('secret')).toThrow(
      ServiceUnavailableException,
    );
    try {
      service.encrypt('secret');
    } catch (error) {
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({
        code: 'META_ADS_NOT_CONFIGURED',
      });
    }
  });

  it.each([1, 2, 3])(
    'rejects tampering with envelope component %s',
    (index) => {
      const parts = service.encrypt('private-meta-access-token').split(':');
      const bytes = Buffer.from(parts[index], 'base64url');
      bytes[0] ^= 1;
      parts[index] = bytes.toString('base64url');
      expect(() => service.decrypt(parts.join(':'))).toThrow();
    },
  );

  it.each([
    '',
    'plaintext-secret',
    'v2:a:b:c',
    'v1::b:c',
    'v1:a::c',
    'v1:a:b:',
    'v1:a:b:c:extra',
  ])('rejects malformed token envelope %s', (value) =>
    expect(() => service.decrypt(value)).toThrow(),
  );

  it('rejects a token encrypted with another key', () => {
    const encrypted = service.encrypt('private-meta-access-token');
    config.get.mockReturnValue(Buffer.alloc(32, 8).toString('base64'));
    expect(() => service.decrypt(encrypted)).toThrow();
  });

  it('reports unavailable configuration during decryption without treating it as corruption', () => {
    const encrypted = service.encrypt('private-meta-access-token');
    config.get.mockReturnValue('');
    expect(() => service.decrypt(encrypted)).toThrow(
      ServiceUnavailableException,
    );
  });
});
