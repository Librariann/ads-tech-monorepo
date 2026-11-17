import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../auth/types/authenticated-user.type';
import { WorkspaceRole } from '../database/entities/enums';
import { CurrentWorkspace } from '../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../workspaces/types/workspace-context.type';
import { CreateGoogleAdsAdGroupDto } from './dto/create-google-ads-ad-group.dto';
import { GoogleAdsAdGroupCreationService } from './google-ads-ad-group-creation.service';

@Controller('workspaces/:workspaceId/integrations/google-ads/campaigns')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(
  WorkspaceRole.OWNER,
  WorkspaceRole.ADMIN,
  WorkspaceRole.MARKETER,
)
export class GoogleAdsAdGroupsController {
  constructor(private readonly creation: GoogleAdsAdGroupCreationService) {}
  @Get('accounts/:accountId/:campaignId/ad-groups/prepare')
  @Header('Cache-Control', 'private, no-store')
  prepare(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('accountId') accountId: string,
    @Param('campaignId') campaignId: string,
    @Query() query: Record<string, unknown>,
  ) {
    this.query(query);
    this.ids(accountId, campaignId);
    return this.creation.prepare(context.workspace.id, accountId, campaignId);
  }
  @Post('accounts/:accountId/:campaignId/ad-groups')
  @Header('Cache-Control', 'private, no-store')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('accountId') accountId: string,
    @Param('campaignId') campaignId: string,
    @Body() input: CreateGoogleAdsAdGroupDto,
    @Query() query: Record<string, unknown>,
  ) {
    this.query(query);
    this.ids(accountId, campaignId);
    return this.creation.create(
      context.workspace.id,
      user.id,
      accountId,
      campaignId,
      input,
    );
  }
  @Get('ad-group-requests/:requestId')
  @Header('Cache-Control', 'private, no-store')
  get(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string,
    @Query() query: Record<string, unknown>,
  ) {
    this.query(query);
    return this.creation.get(context.workspace.id, requestId);
  }
  private query(query: Record<string, unknown>) {
    if (Object.keys(query).length) throw new BadRequestException();
  }
  private ids(...ids: string[]) {
    if (!ids.every((id) => /^[1-9]\d{0,18}$(?![\s\S])/.test(id)))
      throw new BadRequestException();
  }
}
