import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

@Injectable()
export class MetaAdsTokenService {
  constructor(private readonly config: ConfigService) {}

  configured() {
    const encoded = this.config.get<string>('META_TOKEN_ENCRYPTION_KEY', '');
    return (
      /^[A-Za-z0-9+/]{43}=$/.test(encoded) &&
      Buffer.from(encoded, 'base64').length === 32
    );
  }

  encrypt(value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    const ciphertext = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ciphertext.toString('base64url'),
    ].join(':');
  }

  decrypt(value: string) {
    const [version, iv, tag, encrypted, ...rest] = value.split(':');
    if (version !== 'v1' || !iv || !tag || !encrypted || rest.length)
      throw new Error('Invalid encrypted Meta token');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key(),
      Buffer.from(iv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  private key() {
    if (!this.configured())
      throw new ServiceUnavailableException({
        code: 'META_ADS_NOT_CONFIGURED',
        message: 'Meta Ads token encryption is not configured',
      });
    return Buffer.from(
      this.config.get<string>('META_TOKEN_ENCRYPTION_KEY'),
      'base64',
    );
  }
}
