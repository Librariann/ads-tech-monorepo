import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { RedisService } from '../../redis/redis.service';
import { GoogleAdsOAuthState } from '../types/google-ads.type';

@Injectable()
export class GoogleAdsStateService {
  constructor(
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {}

  async create(payload: GoogleAdsOAuthState) {
    const state = randomBytes(32).toString('base64url');
    await this.redisService.client.set(
      this.key(state),
      JSON.stringify(payload),
      'EX',
      this.getTtlSeconds(),
      'NX',
    );
    return state;
  }

  async consume(state: string): Promise<GoogleAdsOAuthState> {
    if (!state || state.length > 256) {
      throw new UnauthorizedException('Invalid Google Ads OAuth state');
    }

    const value = (await this.redisService.client.eval(
      "local value = redis.call('GET', KEYS[1]); if value then redis.call('DEL', KEYS[1]); end; return value",
      1,
      this.key(state),
    )) as string | null;

    if (!value) {
      throw new UnauthorizedException('Expired Google Ads OAuth state');
    }

    try {
      const payload = JSON.parse(value) as GoogleAdsOAuthState;
      if (
        !/^[1-9]\d*$/.test(payload.userId) ||
        !/^[1-9]\d*$/.test(payload.workspaceId)
      ) {
        throw new Error('Invalid state payload');
      }
      return payload;
    } catch {
      throw new UnauthorizedException('Invalid Google Ads OAuth state');
    }
  }

  private getTtlSeconds() {
    const configured = Number(
      this.configService.get<string>(
        'GOOGLE_ADS_OAUTH_STATE_TTL_SECONDS',
        '600',
      ),
    );
    return Number.isSafeInteger(configured) && configured >= 60
      ? configured
      : 600;
  }

  private key(state: string) {
    return `google-ads:oauth-state:${state}`;
  }
}
