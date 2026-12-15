import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuthenticatedUser } from '../auth/types/authenticated-user.type';
import { AdminService } from './admin.service';
import { ListUsersDto } from './dto/list-users.dto';
import {
  GrantManualSubscriptionDto,
  RevokeManualSubscriptionDto,
} from './dto/manual-subscription.dto';
import { PlatformAdminGuard } from './platform-admin.guard';

@Controller('admin')
@UseGuards(JwtAuthGuard, PlatformAdminGuard)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('users')
  listUsers(@Query() query: ListUsersDto) {
    return this.adminService.listUsers(query);
  }

  @Get('plans')
  listPlans() {
    return this.adminService.listPlans();
  }

  @Post('workspaces/:workspaceId/manual-subscription')
  grant(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: GrantManualSubscriptionDto,
  ) {
    return this.adminService.grant(String(workspaceId), actor.id, dto);
  }

  @Post('workspaces/:workspaceId/manual-subscription/revoke')
  revoke(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: RevokeManualSubscriptionDto,
  ) {
    return this.adminService.revoke(String(workspaceId), actor.id, dto);
  }
}
