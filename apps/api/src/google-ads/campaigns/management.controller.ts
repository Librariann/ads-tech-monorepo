import {
  Body,
  BadRequestException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { GoogleAdsCampaignRoutes } from './campaign-access.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../../auth/types/authenticated-user.type';
import { CurrentWorkspace } from '../../workspaces/decorators/current-workspace.decorator';
import { WorkspaceContext } from '../../workspaces/types/workspace-context.type';
import { UpdateGoogleAdsCampaignDto } from './dto/update-campaign.dto';
import { GoogleAdsCampaignManagementService } from './management.service';
import { GoogleAdsCampaignDiscoveryService } from './discovery.service';

@GoogleAdsCampaignRoutes()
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
