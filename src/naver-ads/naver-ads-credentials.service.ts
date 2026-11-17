import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

export interface NaverAdsCredentials {
  customerId: string;
  apiKey: string;
  secretKey: string;
}

export function validNaverCredentials(
  value: unknown,
): value is NaverAdsCredentials {
  const row = value as NaverAdsCredentials;
  return (
    !!row &&
    typeof row === 'object' &&
    typeof row.customerId === 'string' &&
    /^[1-9]\d{0,14}$/.test(row.customerId) &&
    typeof row.apiKey === 'string' &&
    /^[\x21-\x7e]{1,512}$/.test(row.apiKey) &&
    typeof row.secretKey === 'string' &&
    /^[\x21-\x7e]{1,512}$/.test(row.secretKey)
  );
}

@Injectable()
export class NaverAdsCredentialsService {
  constructor(private readonly config: ConfigService) {}

  configured() {
    return /^[A-Za-z0-9+/]{43}=$/.test(
      this.config.get<string>('NAVER_ADS_TOKEN_ENCRYPTION_KEY', ''),
    );
  }

  encrypt(workspaceId: string, credentials: NaverAdsCredentials) {
    if (!validNaverCredentials(credentials))
      throw new Error('Invalid Naver credentials');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv);
    cipher.setAAD(Buffer.from(`${workspaceId}:${credentials.customerId}`));
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(credentials), 'utf8'),
      cipher.final(),
    ]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      encrypted.toString('base64url'),
    ].join(':');
  }

  decrypt(
    workspaceId: string,
    customerId: string,
    value: string,
  ): NaverAdsCredentials {
    const [version, iv, tag, encrypted, ...rest] = value.split(':');
    if (version !== 'v1' || !iv || !tag || !encrypted || rest.length)
      throw new Error('Invalid Naver credentials');
    const cipher = createDecipheriv(
      'aes-256-gcm',
      this.key(),
      Buffer.from(iv, 'base64url'),
    );
    cipher.setAAD(Buffer.from(`${workspaceId}:${customerId}`));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const credentials: unknown = JSON.parse(
      Buffer.concat([
        cipher.update(Buffer.from(encrypted, 'base64url')),
        cipher.final(),
      ]).toString('utf8'),
    );
    if (
      !validNaverCredentials(credentials) ||
      credentials.customerId !== customerId
    )
      throw new Error('Invalid Naver credentials');
    return credentials;
  }

  private key() {
    if (!this.configured())
      throw new ServiceUnavailableException({
        code: 'NAVER_ADS_NOT_CONFIGURED',
        message: 'Naver Ads encryption is not configured',
      });
    return Buffer.from(
      this.config.get<string>('NAVER_ADS_TOKEN_ENCRYPTION_KEY'),
      'base64',
    );
  }
}
