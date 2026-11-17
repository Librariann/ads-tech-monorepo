import {
  BadRequestException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { AdPlatformConnection } from '../database/entities/advertising.entity';
import {
  AdPlatform,
  AdPlatformConnectionStatus,
  UserStatus,
  WorkspaceMemberStatus,
  WorkspaceRole,
  WorkspaceStatus,
} from '../database/entities/enums';
import {
  Workspace,
  WorkspaceMember,
} from '../database/entities/workspace.entity';
import {
  MetaAdsGraphError,
  MetaAdsGraphService,
} from './meta-ads-graph.service';
import { MetaAdsStateService } from './meta-ads-state.service';
import { MetaAdsTokenService } from './meta-ads-token.service';
import { MetaAdsCallbackDto } from './meta-ads.dto';

@Injectable()
export class MetaAdsOAuthService {
  constructor(
    private readonly config: ConfigService,
    private readonly graph: MetaAdsGraphService,
    private readonly state: MetaAdsStateService,
    private readonly tokens: MetaAdsTokenService,
    private readonly dataSource: DataSource,
    @InjectRepository(AdPlatformConnection)
    private readonly connections: Repository<AdPlatformConnection>,
    @InjectRepository(WorkspaceMember)
    private readonly members: Repository<WorkspaceMember>,
  ) {}

  configuration() {
    const snapshot = this.graph.configuration();
    const missing = [...snapshot.missing];
    if (!this.tokens.configured()) missing.push('META_TOKEN_ENCRYPTION_KEY');
    return { configured: snapshot.configured && !missing.length, missing };
  }

  async createAuthorizationUrl(userId: string, workspaceId: string) {
    this.assertConfigured();
    const state = await this.state.create({ userId, workspaceId });
    const params = new URLSearchParams({
      client_id: this.graph.requiredConfig('META_APP_ID'),
      redirect_uri: this.graph.requiredConfig('META_REDIRECT_URI'),
      response_type: 'code',
      state,
      scope: 'ads_read',
    });
    const loginConfig = this.config.get<string>('META_LOGIN_CONFIG_ID')?.trim();
    if (loginConfig) params.set('config_id', loginConfig);
    return {
      authorizationUrl: `https://www.facebook.com/${this.graph.apiVersion()}/dialog/oauth?${params}`,
    };
  }

  async handleCallback(callback: MetaAdsCallbackDto) {
    const state = await this.state.consume(callback.state);
    await this.assertMembership(state.userId, state.workspaceId);
    if (callback.error)
      throw new BadRequestException({
        code: 'META_ADS_AUTHORIZATION_DENIED',
        message: 'Meta authorization was not completed',
      });
    if (!callback.code)
      throw new UnauthorizedException('Missing Meta authorization code');
    this.assertConfigured();
    const token = await this.graph.exchangeCode(callback.code);
    // Serialize reconnects so existing account bindings keep a stable connection ID.
    return this.dataSource.transaction(async (manager) => {
      const workspace = await manager.findOne(Workspace, {
        where: { id: state.workspaceId, status: WorkspaceStatus.ACTIVE },
        lock: { mode: 'pessimistic_write' },
      });
      if (!workspace) throw new NotFoundException('Workspace not found');
      await this.assertMembership(
        state.userId,
        state.workspaceId,
        manager.getRepository(WorkspaceMember),
      );
      const existing = await manager.findOne(AdPlatformConnection, {
        where: {
          workspaceId: state.workspaceId,
          platform: AdPlatform.META_ADS,
          externalUserId: token.externalUserId,
        },
      });
      const connection =
        existing ??
        manager.create(AdPlatformConnection, {
          workspaceId: state.workspaceId,
          platform: AdPlatform.META_ADS,
          externalUserId: token.externalUserId,
          createdById: state.userId,
        });
      Object.assign(connection, {
        status: AdPlatformConnectionStatus.ACTIVE,
        accessTokenCiphertext: this.tokens.encrypt(token.accessToken),
        refreshTokenCiphertext: null,
        tokenExpiresAt: token.expiresAt,
        scopes: token.scopes,
        lastErrorCode: null,
      });
      const saved = await manager.save(connection);
      return { workspaceId: state.workspaceId, connectionId: saved.id };
    });
  }

  async getAccessToken(workspaceId: string, connectionId: string) {
    const connection = await this.connections.findOne({
      where: { id: connectionId, workspaceId, platform: AdPlatform.META_ADS },
      select: {
        id: true,
        status: true,
        accessTokenCiphertext: true,
        tokenExpiresAt: true,
        scopes: true,
      },
    });
    if (!connection) throw new NotFoundException('Meta connection not found');
    if (connection.status !== AdPlatformConnectionStatus.ACTIVE)
      this.reauthorizationError();
    if (
      !connection.tokenExpiresAt ||
      connection.tokenExpiresAt.getTime() <= Date.now() + 60_000 ||
      !connection.scopes.some((scope) =>
        ['ads_read', 'ads_management'].includes(scope),
      )
    ) {
      await this.markReauthorization(
        workspaceId,
        connectionId,
        connection.accessTokenCiphertext,
      );
    }
    try {
      return this.tokens.decrypt(connection.accessTokenCiphertext);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      await this.markReauthorization(
        workspaceId,
        connectionId,
        connection.accessTokenCiphertext,
      );
    }
  }

  async withAccessToken<T>(
    workspaceId: string,
    connectionId: string,
    work: (token: string) => Promise<T>,
  ): Promise<T> {
    const token = await this.getAccessToken(workspaceId, connectionId);
    try {
      return await work(token);
    } catch (error) {
      if (error instanceof MetaAdsGraphError) {
        if (error.reauthorizationRequired) {
          // Do not invalidate credentials replaced by a concurrent successful reconnect.
          const current = await this.connections.findOne({
            where: {
              id: connectionId,
              workspaceId,
              platform: AdPlatform.META_ADS,
            },
            select: { accessTokenCiphertext: true },
          });
          if (
            current &&
            this.tokens.decrypt(current.accessTokenCiphertext) === token
          )
            await this.markReauthorization(
              workspaceId,
              connectionId,
              current.accessTokenCiphertext,
            );
          this.reauthorizationError();
        }
        throw new HttpException(
          {
            code: error.code,
            message: 'Meta Ads request could not be completed',
          },
          error.status,
        );
      }
      throw error;
    }
  }

  private async markReauthorization(
    workspaceId: string,
    connectionId: string,
    ciphertext: string,
  ): Promise<never> {
    await this.connections.update(
      {
        id: connectionId,
        workspaceId,
        platform: AdPlatform.META_ADS,
        accessTokenCiphertext: ciphertext,
      },
      {
        status: AdPlatformConnectionStatus.REAUTH_REQUIRED,
        lastErrorCode: 'META_ADS_REAUTH_REQUIRED',
      },
    );
    return this.reauthorizationError();
  }

  private reauthorizationError(): never {
    throw new UnauthorizedException({
      code: 'META_ADS_REAUTH_REQUIRED',
      message: 'Meta connection requires authorization',
    });
  }

  private assertConfigured() {
    if (!this.configuration().configured)
      throw new ServiceUnavailableException({
        code: 'META_ADS_NOT_CONFIGURED',
        message: 'Meta Ads is not configured',
      });
  }

  private async assertMembership(
    userId: string,
    workspaceId: string,
    repository = this.members,
  ) {
    const member = await repository.findOne({
      where: {
        userId,
        workspaceId,
        status: WorkspaceMemberStatus.ACTIVE,
        role: In([WorkspaceRole.OWNER, WorkspaceRole.ADMIN]),
        workspace: { status: WorkspaceStatus.ACTIVE },
        user: { status: UserStatus.ACTIVE },
      },
    });
    if (!member) throw new NotFoundException('Workspace not found');
  }
}
