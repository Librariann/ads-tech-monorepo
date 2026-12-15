import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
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
import { CreateGoogleAdsCampaignDto } from './dto/create-google-ads-campaign.dto';
import { GoogleAdsCampaignCreationService } from './google-ads-campaign-creation.service';

@Controller('workspaces/:workspaceId/integrations/google-ads/campaigns')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(
  WorkspaceRole.OWNER,
  WorkspaceRole.ADMIN,
  WorkspaceRole.MARKETER,
)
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
