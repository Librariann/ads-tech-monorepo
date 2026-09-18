import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AdPlatformConnection } from '../database/entities/advertising.entity';
import {
  AdPlatform,
  AdPlatformConnectionStatus,
  UserStatus,
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../database/entities/enums';
import { WorkspaceMember } from '../database/entities/workspace.entity';
import { GoogleAdsCallbackDto } from './dto/google-ads-callback.dto';
import {
  GoogleAdsHttpError,
  GoogleAdsHttpService,
} from './google-ads-http.service';
import { GoogleAdsStateService } from './google-ads-state.service';
import { TokenEncryptionService } from './token-encryption.service';
import { GoogleAdsTokenResponse } from './types/google-ads.type';

@Injectable()
export class GoogleAdsOAuthService {
  private readonly authorizationUrl =
    'https://accounts.google.com/o/oauth2/v2/auth';
  private readonly tokenUrl = 'https://oauth2.googleapis.com/token';
  private readonly scope = 'https://www.googleapis.com/auth/adwords';

  constructor(
    private readonly configService: ConfigService,
    private readonly stateService: GoogleAdsStateService,
    private readonly httpService: GoogleAdsHttpService,
    private readonly encryptionService: TokenEncryptionService,
    @InjectRepository(AdPlatformConnection)
    private readonly connectionsRepository: Repository<AdPlatformConnection>,
    @InjectRepository(WorkspaceMember)
    private readonly workspaceMembersRepository: Repository<WorkspaceMember>,
  ) {}

  async createAuthorizationUrl(userId: string, workspaceId: string) {
    const clientId = this.requiredConfig('GOOGLE_ADS_CLIENT_ID');
    const redirectUri = this.requiredConfig('GOOGLE_ADS_REDIRECT_URI');
    const state = await this.stateService.create({ userId, workspaceId });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      scope: this.scope,
      state,
    });

    return { authorizationUrl: `${this.authorizationUrl}?${params}` };
  }

  async handleCallback(callback: GoogleAdsCallbackDto) {
    const state = await this.stateService.consume(callback.state);
    await this.assertCallbackPermission(state.userId, state.workspaceId);

    if (callback.error) {
      throw new BadRequestException({
        code: 'GOOGLE_ADS_AUTHORIZATION_DENIED',
        message: 'Google Ads authorization was not completed',
      });
    }
    if (!callback.code) {
      throw new UnauthorizedException('Missing Google Ads authorization code');
    }

    const token = await this.exchangeAuthorizationCode(callback.code);
    if (!token.access_token || !token.refresh_token) {
      throw new BadGatewayException({
        code: 'GOOGLE_ADS_REFRESH_TOKEN_MISSING',
        message: 'Google did not return the required OAuth tokens',
      });
    }

    const connection = this.connectionsRepository.create({
      workspaceId: state.workspaceId,
      platform: AdPlatform.GOOGLE_ADS,
      status: AdPlatformConnectionStatus.ACTIVE,
      accessTokenCiphertext: this.encryptionService.encrypt(token.access_token),
      refreshTokenCiphertext: this.encryptionService.encrypt(
        token.refresh_token,
      ),
      tokenExpiresAt: this.expiresAt(token.expires_in),
      scopes: token.scope
        ? token.scope.split(' ').filter(Boolean)
        : [this.scope],
      createdById: state.userId,
    });

    const saved = await this.connectionsRepository.save(connection);
    return { workspaceId: state.workspaceId, connectionId: saved.id };
  }

  async getAccessToken(workspaceId: string, connectionId: string) {
    const connection = await this.findConnectionWithTokens(
      workspaceId,
      connectionId,
    );
    const refreshThreshold = Date.now() + 60_000;

    if (
      connection.tokenExpiresAt &&
      connection.tokenExpiresAt.getTime() > refreshThreshold
    ) {
      return this.encryptionService.decrypt(connection.accessTokenCiphertext);
    }

    if (!connection.refreshTokenCiphertext) {
      await this.requireReauthorization(connection, 'REFRESH_TOKEN_MISSING');
    }

    try {
      const token = await this.httpService.postForm<GoogleAdsTokenResponse>(
        this.tokenUrl,
        new URLSearchParams({
          client_id: this.requiredConfig('GOOGLE_ADS_CLIENT_ID'),
          client_secret: this.requiredConfig('GOOGLE_ADS_CLIENT_SECRET'),
          refresh_token: this.encryptionService.decrypt(
            connection.refreshTokenCiphertext,
          ),
          grant_type: 'refresh_token',
        }),
      );

      connection.accessTokenCiphertext = this.encryptionService.encrypt(
        token.access_token,
      );
      connection.tokenExpiresAt = this.expiresAt(token.expires_in);
      connection.status = AdPlatformConnectionStatus.ACTIVE;
      connection.lastErrorCode = undefined;
      await this.connectionsRepository.save(connection);
      return token.access_token;
    } catch (error) {
      if (error instanceof GoogleAdsHttpError && error.status === 400) {
        await this.requireReauthorization(connection, 'TOKEN_REFRESH_FAILED');
      }
      throw this.upstreamError(error);
    }
  }

  async markReauthorizationRequired(
    workspaceId: string,
    connectionId: string,
    errorCode: string,
  ): Promise<never> {
    const connection = await this.connectionsRepository.findOne({
      where: {
        id: connectionId,
        workspaceId,
        platform: AdPlatform.GOOGLE_ADS,
      },
    });
    if (!connection) {
      throw new NotFoundException('Google Ads connection not found');
    }
    return this.requireReauthorization(connection, errorCode);
  }

  private async exchangeAuthorizationCode(code: string) {
    try {
      return await this.httpService.postForm<GoogleAdsTokenResponse>(
        this.tokenUrl,
        new URLSearchParams({
          code,
          client_id: this.requiredConfig('GOOGLE_ADS_CLIENT_ID'),
          client_secret: this.requiredConfig('GOOGLE_ADS_CLIENT_SECRET'),
          redirect_uri: this.requiredConfig('GOOGLE_ADS_REDIRECT_URI'),
          grant_type: 'authorization_code',
        }),
      );
    } catch (error) {
      throw this.upstreamError(error);
    }
  }

  private async assertCallbackPermission(userId: string, workspaceId: string) {
    const membership = await this.workspaceMembersRepository.findOne({
      where: {
        userId,
        workspaceId,
        role: In([WorkspaceRole.OWNER, WorkspaceRole.ADMIN]),
        status: WorkspaceMemberStatus.ACTIVE,
        workspace: { status: WorkspaceStatus.ACTIVE },
        user: { status: UserStatus.ACTIVE },
      },
      relations: { workspace: true, user: true },
    });

    if (!membership) {
      throw new NotFoundException('Workspace not found');
    }
  }

  private async findConnectionWithTokens(
    workspaceId: string,
    connectionId: string,
  ) {
    const connection = await this.connectionsRepository.findOne({
      where: {
        id: connectionId,
        workspaceId,
        platform: AdPlatform.GOOGLE_ADS,
      },
      select: {
        id: true,
        workspaceId: true,
        platform: true,
        status: true,
        accessTokenCiphertext: true,
        refreshTokenCiphertext: true,
        tokenExpiresAt: true,
        scopes: true,
        lastErrorCode: true,
        createdById: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!connection) {
      throw new NotFoundException('Google Ads connection not found');
    }
    if (connection.status !== AdPlatformConnectionStatus.ACTIVE) {
      throw new UnauthorizedException({
        code: 'GOOGLE_ADS_REAUTH_REQUIRED',
        message: 'Google Ads connection requires authorization',
      });
    }
    return connection;
  }

  private async requireReauthorization(
    connection: AdPlatformConnection,
    errorCode: string,
  ): Promise<never> {
    connection.status = AdPlatformConnectionStatus.REAUTH_REQUIRED;
    connection.lastErrorCode = errorCode;
    await this.connectionsRepository.save(connection);
    throw new UnauthorizedException({
      code: 'GOOGLE_ADS_REAUTH_REQUIRED',
      message: 'Google Ads connection requires authorization',
    });
  }

  private expiresAt(expiresIn: number) {
    const seconds = Number(expiresIn);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new BadGatewayException('Google returned an invalid token expiry');
    }
    return new Date(Date.now() + seconds * 1000);
  }

  private upstreamError(error: unknown) {
    if (error instanceof GoogleAdsHttpError) {
      return new BadGatewayException({
        code: 'GOOGLE_ADS_OAUTH_ERROR',
        message: 'Google rejected the OAuth token request',
      });
    }
    return error;
  }

  private requiredConfig(name: string) {
    const value = this.configService.get<string>(name)?.trim();
    if (!value) {
      throw new ServiceUnavailableException(`${name} is not configured`);
    }
    return value;
  }
}
