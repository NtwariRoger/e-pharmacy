import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  addressSchema,
  AddressInput,
  adminCreateUserSchema,
  AdminCreateUserInput,
  adminListUsersQuerySchema,
  adminUpdateUserStatusSchema,
  objectIdSchema,
  Permission,
  updateProfileSchema,
  UpdateProfileInput,
} from '@ropharma/shared';
import { z } from 'zod';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { CurrentUser, ReqMeta, RequirePermissions } from '../../common/auth/decorators';
import { ApiZodBody, ApiZodQuery, ZodValidationPipe } from '../../common/validation/zod';
import { UsersService } from './users.service';

const idPipe = new ZodValidationPipe(objectIdSchema);

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users/me')
@RequirePermissions(Permission.PROFILE_MANAGE)
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'My profile' })
  me(@CurrentUser() user: AuthUser) {
    return this.users.getMe(user.id);
  }

  @Patch()
  @ApiZodBody(updateProfileSchema)
  update(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(updateProfileSchema)) body: UpdateProfileInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.users.updateMe(user.id, body, meta);
  }

  @Post('addresses')
  @ApiZodBody(addressSchema)
  addAddress(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(addressSchema)) body: AddressInput) {
    return this.users.addAddress(user.id, body);
  }

  @Patch('addresses/:id')
  @ApiZodBody(addressSchema)
  updateAddress(
    @CurrentUser() user: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(addressSchema)) body: AddressInput,
  ) {
    return this.users.updateAddress(user.id, id, body);
  }

  @Delete('addresses/:id')
  @HttpCode(204)
  async deleteAddress(@CurrentUser() user: AuthUser, @Param('id', idPipe) id: string) {
    await this.users.deleteAddress(user.id, id);
  }

  @Get('export')
  @ApiOperation({ summary: 'Download all my personal data (data portability)' })
  export(@CurrentUser() user: AuthUser, @ReqMeta() meta: RequestMeta) {
    return this.users.exportData(user.id, meta);
  }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete my account (personal data is erased; legal records are kept pseudonymised)' })
  async deleteMe(@CurrentUser() user: AuthUser, @ReqMeta() meta: RequestMeta) {
    await this.users.deleteMe(user.id, meta);
  }
}

@ApiTags('Admin · Users')
@ApiBearerAuth()
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermissions(Permission.USERS_READ)
  @ApiZodQuery(adminListUsersQuerySchema)
  list(@Query(new ZodValidationPipe(adminListUsersQuerySchema)) q: z.infer<typeof adminListUsersQuerySchema>) {
    return this.users.adminList(q);
  }

  @Get(':id')
  @RequirePermissions(Permission.USERS_READ)
  get(@Param('id', idPipe) id: string) {
    return this.users.adminGet(id);
  }

  @Post()
  @RequirePermissions(Permission.USERS_MANAGE)
  @ApiOperation({ summary: 'Create a pharmacist, rider or (Super Admin only) staff account' })
  @ApiZodBody(adminCreateUserSchema)
  create(
    @CurrentUser() actor: AuthUser,
    @Body(new ZodValidationPipe(adminCreateUserSchema)) body: AdminCreateUserInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.users.adminCreate(body, actor, meta);
  }

  @Patch(':id/status')
  @RequirePermissions(Permission.USERS_MANAGE)
  @ApiOperation({ summary: 'Activate, suspend or ban a user (signs them out everywhere)' })
  @ApiZodBody(adminUpdateUserStatusSchema)
  updateStatus(
    @CurrentUser() actor: AuthUser,
    @Param('id', idPipe) id: string,
    @Body(new ZodValidationPipe(adminUpdateUserStatusSchema)) body: z.infer<typeof adminUpdateUserStatusSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.users.adminUpdateStatus(id, body.status, body.reason, actor, meta);
  }

  @Post(':id/impersonate')
  @RequirePermissions(Permission.USERS_IMPERSONATE)
  @ApiOperation({ summary: 'Get a 1-hour access token as this (non-staff) user. Audited.' })
  impersonate(@CurrentUser() actor: AuthUser, @Param('id', idPipe) id: string, @ReqMeta() meta: RequestMeta) {
    return this.users.impersonate(id, actor, meta);
  }
}
