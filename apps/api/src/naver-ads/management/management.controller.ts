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
import { Response } from 'express';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../../auth/types/authenticated-user.type';
import { WorkspaceRole } from '../../database/entities/enums';
import { CurrentWorkspace } from '../../workspaces/decorators/current-workspace.decorator';
import { WorkspaceRoles } from '../../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../workspaces/guards/workspace-role.guard';
import { WorkspaceContext } from '../../workspaces/types/workspace-context.type';
import {
  NaverAdgroupsQueryDto,
  NaverKeywordsQueryDto,
  NaverManagementOperationDto,
  NaverManagementQueryDto,
} from './management.dto';
import { NaverAdsManagementService } from './management.service';

@Controller('workspaces/:workspaceId/integrations/naver/management')
@UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard)
@WorkspaceRoles(
  WorkspaceRole.OWNER,
  WorkspaceRole.ADMIN,
  WorkspaceRole.MARKETER,
  WorkspaceRole.VIEWER,
)
export class NaverAdsManagementController {
  constructor(private readonly management: NaverAdsManagementService) {}
  @Get('campaigns')
  @Header('Cache-Control', 'private, no-store')
  campaigns(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @Query() q: NaverManagementQueryDto,
  ) {
    this.id(q.accountId);
    return this.management.campaigns(ctx.workspace.id, q.accountId);
  }
  @Get('channels')
  @Header('Cache-Control', 'private, no-store')
  channels(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @Query() q: NaverManagementQueryDto,
  ) {
    this.id(q.accountId);
    return this.management.channels(ctx.workspace.id, q.accountId);
  }
  @Get('adgroups')
  @Header('Cache-Control', 'private, no-store')
  adgroups(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @Query() q: NaverAdgroupsQueryDto,
  ) {
    this.id(q.accountId);
    return this.management.adgroups(
      ctx.workspace.id,
      q.accountId,
      q.campaignId,
    );
  }
  @Get('keywords')
  @Header('Cache-Control', 'private, no-store')
  keywords(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @Query() q: NaverKeywordsQueryDto,
  ) {
    this.id(q.accountId);
    return this.management.keywords(
      ctx.workspace.id,
      q.accountId,
      q.campaignId,
      q.adgroupId,
    );
  }
  @Get('pending')
  @Header('Cache-Control', 'private, no-store')
  async pending(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @Query() q: NaverManagementQueryDto,
    @Res() response: Response,
  ) {
    this.id(q.accountId);
    // Nest otherwise serializes null as an empty body, which is not a JSON response.
    response.setHeader('Cache-Control', 'private, no-store');
    return response
      .status(200)
      .json(await this.management.pending(ctx.workspace.id, q.accountId));
  }
  @Get('operations/:requestId')
  @Header('Cache-Control', 'private, no-store')
  operation(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @Param('requestId') requestId: string,
  ) {
    if (
      !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(
        requestId,
      )
    )
      throw new NotFoundException('Naver operation not found');
    return this.management.getOperation(
      ctx.workspace.id,
      requestId.toLowerCase(),
    );
  }
  @Post('operations')
  @Header('Cache-Control', 'private, no-store')
  @WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
  execute(
    @CurrentWorkspace() ctx: WorkspaceContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: NaverManagementOperationDto,
  ) {
    this.id(input.accountId);
    return this.management.execute(ctx.workspace.id, user.id, input);
  }
  private id(id: string) {
    if (
      !/^[1-9]\d{0,18}$/.test(id) ||
      BigInt(id) > BigInt('9223372036854775807')
    )
      throw new NotFoundException('Naver account not found');
  }
}
