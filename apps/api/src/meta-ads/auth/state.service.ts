import { Injectable, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { RedisService } from '../../redis/redis.service';

export type MetaAdsOAuthState = { userId: string; workspaceId: string };

@Injectable()
export class MetaAdsStateService {
  constructor(private readonly redis: RedisService) {}

  async create(payload: MetaAdsOAuthState) {
    const state = randomBytes(32).toString('base64url');
    const saved = await this.redis.client.set(
      this.key(state),
      JSON.stringify(payload),
      'EX',
      600,
      'NX',
    );
    if (saved !== 'OK') throw new Error('Could not reserve OAuth state');
    return state;
  }

  async consume(state: string): Promise<MetaAdsOAuthState> {
    if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state)) {
      throw new UnauthorizedException('Invalid Meta OAuth state');
    }
    const value = await this.redis.client.eval(
      "local v = redis.call('GET', KEYS[1]); if v then redis.call('DEL', KEYS[1]); end; return v",
      1,
      this.key(state),
    );
    try {
      if (typeof value !== 'string') throw new Error();
      const payload = JSON.parse(value) as MetaAdsOAuthState;
      if (
        !/^[1-9]\d*$/.test(payload?.userId) ||
        !/^[1-9]\d*$/.test(payload?.workspaceId)
      )
        throw new Error();
      return payload;
    } catch {
      throw new UnauthorizedException('Expired or invalid Meta OAuth state');
    }
  }

  private key(state: string) {
    return `meta-ads:oauth-state:${state}`;
  }
}
