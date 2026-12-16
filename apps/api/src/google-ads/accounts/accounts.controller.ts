import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../../auth/types/authenticated-user.type';
import { EntitlementService } from '../../billing/entitlement.service';
import {
  EntitlementResource,
  WorkspaceRole,
} from '../../database/entities/enums';
import { CurrentWorkspace } from '../../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../../workspaces/types/workspace-context.type';
import { GoogleAdsOnboardingQueryDto } from './dto/onboarding-query.dto';
import { RegisterGoogleAdsAccountDto } from './dto/register-account.dto';
import { GoogleAdsConnectionsService } from './connections.service';
import { GoogleAdsOAuthService } from '../auth/oauth.service';
import { GoogleAdsOnboardingService } from './onboarding.service';
import { GoogleAdsAccountCreationService } from './creation.service';
import {
  CreateGoogleAdsAccountDto,
  InvitationConsentDto,
} from './dto/create-account.dto';

@Controller('workspaces/:workspaceId/integrations/google-ads')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
export class GoogleAdsAccountsController {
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
