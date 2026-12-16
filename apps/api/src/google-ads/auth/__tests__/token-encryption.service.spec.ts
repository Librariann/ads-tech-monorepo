import { ConfigService } from '@nestjs/config';
import { TokenEncryptionService } from '../token-encryption.service';

describe('TokenEncryptionService', () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  const configService = {
    get: jest.fn().mockReturnValue(key),
  } as unknown as ConfigService;
  const service = new TokenEncryptionService(configService);

  it('encrypts and decrypts a token without storing plaintext', () => {
    const encrypted = service.encrypt('refresh-token-value');

    expect(encrypted).not.toContain('refresh-token-value');
    expect(service.decrypt(encrypted)).toBe('refresh-token-value');
  });

  it('rejects a modified authentication tag', () => {
    const parts = service.encrypt('access-token-value').split(':');
    parts[2] = Buffer.alloc(16, 3).toString('base64url');

    expect(() => service.decrypt(parts.join(':'))).toThrow();
  });
});
