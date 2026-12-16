import { applyDecorators, Controller, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import { WorkspaceRole } from '../../database/entities/enums';
import { WorkspaceRoles } from '../../workspaces/decorators/workspace-roles.decorator';
import { WorkspaceMemberGuard } from '../../workspaces/guards/workspace-member.guard';
import { WorkspaceRoleGuard } from '../../workspaces/guards/workspace-role.guard';

export function GoogleAdsCampaignRoutes() {
  return applyDecorators(
    Controller('workspaces/:workspaceId/integrations/google-ads/campaigns'),
    UseGuards(JwtAuthGuard, WorkspaceMemberGuard, WorkspaceRoleGuard),
    WorkspaceRoles(
      WorkspaceRole.OWNER,
      WorkspaceRole.ADMIN,
      WorkspaceRole.MARKETER,
    ),
  );
}
