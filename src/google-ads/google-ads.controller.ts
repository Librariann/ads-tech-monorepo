import {
  Body,
  Controller,
  Get,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../auth/types/authenticated-user.type';
import { WorkspaceRole } from '../database/entities/enums';
import { CurrentWorkspace } from '../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../workspaces/types/workspace-context.type';
import { GoogleAdsCallbackDto } from './dto/google-ads-callback.dto';
import { RegisterGoogleAdsAccountDto } from './dto/register-google-ads-account.dto';
import { GoogleAdsConnectionsService } from './google-ads-connections.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';

@Controller('workspaces/:workspaceId/integrations/google-ads')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
export class GoogleAdsController {
  constructor(
    private readonly oauthService: GoogleAdsOAuthService,
    private readonly connectionsService: GoogleAdsConnectionsService,
  ) {}

  @Post('oauth/start')
  startOAuth(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() workspace: WorkspaceContext,
  ) {
    return this.oauthService.createAuthorizationUrl(
      user.id,
      workspace.workspace.id,
    );
  }

  @Get('connections')
  listConnections(@CurrentWorkspace() workspace: WorkspaceContext) {
    return this.connectionsService.listConnections(workspace.workspace.id);
  }

  @Get('connections/:connectionId/available-accounts')
  listAccessibleAccounts(
    @CurrentWorkspace() workspace: WorkspaceContext,
    @Param('connectionId') connectionId: string,
  ) {
    this.assertId(connectionId);
    return this.connectionsService.listAccessibleAccounts(
      workspace.workspace.id,
      connectionId,
    );
  }

  @Get('accounts')
  listRegisteredAccounts(@CurrentWorkspace() workspace: WorkspaceContext) {
    return this.connectionsService.listRegisteredAccounts(
      workspace.workspace.id,
    );
  }

  @Post('accounts')
  registerAccount(
    @CurrentWorkspace() workspace: WorkspaceContext,
    @Body() registration: RegisterGoogleAdsAccountDto,
  ) {
    return this.connectionsService.registerAccount(
      workspace.workspace.id,
      registration,
    );
  }

  private assertId(value: string) {
    if (!/^[1-9]\d*$/.test(value)) {
      throw new NotFoundException('Google Ads connection not found');
    }
  }
}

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
      const path = `/workspaces/${result.workspaceId}/settings`;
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
        this.frontendUrl('/workspaces', {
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
