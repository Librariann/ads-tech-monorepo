import { Controller, Get, Logger, Query, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { GoogleAdsCallbackDto } from './dto/callback.dto';
import { GoogleAdsOAuthService } from './oauth.service';

@Controller('integrations/google-ads/oauth')
export class GoogleAdsOAuthCallbackController {
  private readonly logger = new Logger(GoogleAdsOAuthCallbackController.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly oauthService: GoogleAdsOAuthService,
  ) {}

  @Get('callback')
  async callback(
    @Query() callback: GoogleAdsCallbackDto,
    @Res() response: Response,
  ) {
    try {
      const result = await this.oauthService.handleCallback(callback);
      const path = `/workspaces/${result.workspaceId}/advertising`;
      return response.redirect(
        302,
        this.frontendUrl(path, {
          googleAds: 'connected',
          connectionId: result.connectionId,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Google Ads OAuth callback failed: ${this.errorName(error)}`,
      );
      return response.redirect(
        302,
        this.frontendUrl('/advertising', {
          googleAds: 'connection_failed',
        }),
      );
    }
  }

  private frontendUrl(path: string, query: Record<string, string>) {
    const frontendUrl = this.configService
      .get<string>('FRONTEND_URL', 'http://localhost:3000')
      .replace(/\/+$/, '');
    const url = new URL(`${frontendUrl}${path}`);
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  }

  private errorName(error: unknown) {
    return error instanceof Error ? error.name : 'UnknownError';
  }
}
