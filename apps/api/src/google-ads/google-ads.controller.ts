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
import { EntitlementService } from '../billing/entitlement.service';
import { EntitlementResource, WorkspaceRole } from '../database/entities/enums';
import { CurrentWorkspace } from '../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../workspaces/types/workspace-context.type';
import { GoogleAdsCallbackDto } from './dto/google-ads-callback.dto';
import { GoogleAdsOnboardingQueryDto } from './dto/google-ads-onboarding-query.dto';
import { RegisterGoogleAdsAccountDto } from './dto/register-google-ads-account.dto';
import { GoogleAdsConnectionsService } from './google-ads-connections.service';
import { GoogleAdsOAuthService } from './google-ads-oauth.service';
import { GoogleAdsOnboardingService } from './google-ads-onboarding.service';
import { GoogleAdsAccountCreationService } from './google-ads-account-creation.service';
import {
  CreateGoogleAdsAccountDto,
  InvitationConsentDto,
} from './dto/create-google-ads-account.dto';

@Controller('workspaces/:workspaceId/integrations/google-ads')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
export class GoogleAdsController {
  constructor(
    private readonly oauthService: GoogleAdsOAuthService,
    private readonly connectionsService: GoogleAdsConnectionsService,
    private readonly onboardingService: GoogleAdsOnboardingService,
    private readonly entitlementService: EntitlementService,
    private readonly creationService: GoogleAdsAccountCreationService,
  ) {}

  @Get('account-creation')
  accountCreationAvailability(@CurrentWorkspace() workspace: WorkspaceContext) {
    return this.creationService.availability(workspace.workspace.id);
  }

  @Post('account-creations')
  createAccount(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() workspace: WorkspaceContext,
    @Body() input: CreateGoogleAdsAccountDto,
  ) {
    return this.creationService.create(workspace.workspace.id, user.id, input);
  }

  @Post('account-creations/:id/retry-invitation')
  retryInvitation(
    @CurrentWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
    @Body() input: InvitationConsentDto,
  ) {
    this.assertId(id);
    return this.creationService.retryInvitation(
      workspace.workspace.id,
      id,
      input,
    );
  }

  @Post('oauth/start')
  async startOAuth(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() workspace: WorkspaceContext,
  ) {
    await this.entitlementService.check(
      workspace.workspace.id,
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    return this.oauthService.createAuthorizationUrl(
      user.id,
      workspace.workspace.id,
    );
  }

  @Get('onboarding')
  getOnboarding(
    @CurrentWorkspace() workspace: WorkspaceContext,
    @Query() query: GoogleAdsOnboardingQueryDto,
  ) {
    return this.onboardingService.getOnboarding(
      workspace.workspace.id,
      query.connectionId,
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
