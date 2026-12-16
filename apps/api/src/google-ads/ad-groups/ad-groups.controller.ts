import {
  BadRequestException,
  Body,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { GoogleAdsCampaignRoutes } from '../campaigns/campaign-access.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../../auth/types/authenticated-user.type';
import { CurrentWorkspace } from '../../workspaces/decorators/current-workspace.decorator';
import { WorkspaceContext } from '../../workspaces/types/workspace-context.type';
import { CreateGoogleAdsAdGroupDto } from './dto/create-ad-group.dto';
import { GoogleAdsAdGroupCreationService } from './creation.service';

@GoogleAdsCampaignRoutes()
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
