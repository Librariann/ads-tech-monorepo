import {
  Body,
  BadRequestException,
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
import { UpdateGoogleAdsCampaignDto } from './dto/update-google-ads-campaign.dto';
import { GoogleAdsCampaignManagementService } from './google-ads-campaign-management.service';
import { GoogleAdsCampaignDiscoveryService } from './google-ads-campaign-discovery.service';

@Controller('workspaces/:workspaceId/integrations/google-ads/campaigns')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(
  WorkspaceRole.OWNER,
  WorkspaceRole.ADMIN,
  WorkspaceRole.MARKETER,
)
export class GoogleAdsCampaignManagementController {
  constructor(
    private readonly management: GoogleAdsCampaignManagementService,
    private readonly discovery: GoogleAdsCampaignDiscoveryService,
  ) {}
  @Get('accounts/:accountId/:campaignId/ads')
  @Header('Cache-Control', 'private, no-store')
  discover(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('accountId') accountId: string,
    @Param('campaignId') campaignId: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (
      Object.keys(query).length ||
      ![accountId, campaignId].every((id) => /^[1-9]\d{0,18}$/.test(id))
    )
      throw new BadRequestException();
    return this.discovery.get(context.workspace.id, accountId, campaignId);
  }
  @Get('managed')
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentWorkspace() context: WorkspaceContext) {
    return this.management.list(context.workspace.id);
  }
  @Get('managed/:creationRequestId')
  @Header('Cache-Control', 'private, no-store')
  get(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('creationRequestId', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.management.get(context.workspace.id, id);
  }
  @Post('managed/:creationRequestId/updates')
  @Header('Cache-Control', 'private, no-store')
  update(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('creationRequestId', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: UpdateGoogleAdsCampaignDto,
  ) {
    return this.management.update(context.workspace.id, user.id, id, input);
  }
  @Get('updates/:requestId')
  @Header('Cache-Control', 'private, no-store')
  getUpdate(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.management.getUpdate(context.workspace.id, id);
  }
}
