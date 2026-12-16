import { Body, Get, Header, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { GoogleAdsCampaignRoutes } from './campaign-access.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../../auth/types/authenticated-user.type';
import { CurrentWorkspace } from '../../workspaces/decorators/current-workspace.decorator';
import { WorkspaceContext } from '../../workspaces/types/workspace-context.type';
import { CreateGoogleAdsCampaignDto } from './dto/create-campaign.dto';
import { GoogleAdsCampaignCreationService } from './creation.service';

@GoogleAdsCampaignRoutes()
export class GoogleAdsCampaignsController {
  constructor(private readonly creation: GoogleAdsCampaignCreationService) {}
  @Post()
  @Header('Cache-Control', 'private, no-store')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentWorkspace() context: WorkspaceContext,
    @Body() input: CreateGoogleAdsCampaignDto,
  ) {
    return this.creation.create(context.workspace.id, user.id, input);
  }
  @Get('requests/:requestId')
  @Header('Cache-Control', 'private, no-store')
  get(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string,
  ) {
    return this.creation.get(context.workspace.id, requestId);
  }

  @Get('requests/:requestId/details')
  @Header('Cache-Control', 'private, no-store')
  details(
    @CurrentWorkspace() context: WorkspaceContext,
    @Param('requestId', new ParseUUIDPipe({ version: '4' })) requestId: string,
  ) {
    return this.creation.details(context.workspace.id, requestId);
  }
}
