import {
  Body,
  Controller,
  Get,
  Header,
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
import { MetaAdsConnectionsService } from './meta-ads-connections.service';
import { MetaAdsOAuthService } from './meta-ads-oauth.service';
import { MetaAdsReportingService } from './meta-ads-reporting.service';
import {
  MetaAdsCallbackDto,
  MetaAdsReportQueryDto,
  RegisterMetaAdsAccountDto,
} from './meta-ads.dto';

@Controller('workspaces/:workspaceId/integrations/meta')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
export class MetaAdsController {
  constructor(
    private readonly oauth: MetaAdsOAuthService,
    private readonly connections: MetaAdsConnectionsService,
    private readonly reporting: MetaAdsReportingService,
    private readonly entitlement: EntitlementService,
  ) {}

  @Get('configuration')
  @WorkspaceRoles(
    WorkspaceRole.OWNER,
    WorkspaceRole.ADMIN,
    WorkspaceRole.MARKETER,
    WorkspaceRole.VIEWER,
  )
  @Header('Cache-Control', 'private, no-store')
  configuration() {
    return this.oauth.configuration();
  }

  @Post('oauth/start')
  @Header('Cache-Control', 'private, no-store')
  async start(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() context: WorkspaceContext,
  ) {
    await this.entitlement.check(
      context.workspace.id,
      EntitlementResource.AD_ACCOUNTS,
      0,
    );
    return this.oauth.createAuthorizationUrl(user.id, context.workspace.id);
  }

  @Get('connections')
  @Header('Cache-Control', 'private, no-store')
  listConnections(@CurrentWorkspace() context: WorkspaceContext) {
    return this.connections.listConnections(context.workspace.id);
  }

  @Get('connections/:connectionId/available-accounts')
  @Header('Cache-Control', 'private, no-store')
  availableAccounts(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('connectionId') id: string,
  ) {
    this.assertId(id);
    return this.connections.listAccessibleAccounts(context.workspace.id, id);
  }

  @Get('accounts')
  @WorkspaceRoles(
    WorkspaceRole.OWNER,
    WorkspaceRole.ADMIN,
    WorkspaceRole.MARKETER,
    WorkspaceRole.VIEWER,
  )
  @Header('Cache-Control', 'private, no-store')
  accounts(@CurrentWorkspace() context: WorkspaceContext) {
    return this.connections.listRegisteredAccounts(context.workspace.id);
  }

  @Post('accounts')
  @Header('Cache-Control', 'private, no-store')
  register(
    @CurrentWorkspace() context: WorkspaceContext,
    @Body() input: RegisterMetaAdsAccountDto,
  ) {
    this.assertId(input.connectionId);
    return this.connections.register(context.workspace.id, input);
  }

  @Get('report')
  @WorkspaceRoles(
    WorkspaceRole.OWNER,
    WorkspaceRole.ADMIN,
    WorkspaceRole.MARKETER,
    WorkspaceRole.VIEWER,
  )
  @Header('Cache-Control', 'private, no-store')
  report(
    @CurrentWorkspace() context: WorkspaceContext,
    @Query() query: MetaAdsReportQueryDto,
  ) {
    this.assertId(query.accountId);
    return this.reporting.getReport(context.workspace.id, query);
  }

  private assertId(id: string) {
    if (
      !/^[1-9]\d{0,18}$/.test(id) ||
      BigInt(id) > BigInt('9223372036854775807')
    )
      throw new NotFoundException('Meta resource not found');
  }
}

@Controller('integrations/meta/oauth')
export class MetaAdsOAuthCallbackController {
  constructor(
    private readonly oauth: MetaAdsOAuthService,
    private readonly config: ConfigService,
  ) {}

  @Get('callback')
  async callback(
    @Query() callback: MetaAdsCallbackDto,
    @Res() response: Response,
  ) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const result = await this.oauth.handleCallback(callback);
      return response.redirect(
        302,
        this.frontendUrl(`/workspaces/${result.workspaceId}/advertising`, {
          platform: 'meta',
          meta: 'connected',
          connectionId: result.connectionId,
        }),
      );
    } catch {
      return response.redirect(
        302,
        this.frontendUrl('/advertising', {
          platform: 'meta',
          meta: 'connection_failed',
        }),
      );
    }
  }

  private frontendUrl(path: string, query: Record<string, string>) {
    const url = new URL(
      path,
      this.config.get<string>('FRONTEND_URL', 'http://localhost:3000'),
    );
    Object.entries(query).forEach(([key, value]) =>
      url.searchParams.set(key, value),
    );
    return url.toString();
  }
}
