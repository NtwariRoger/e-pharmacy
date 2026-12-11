import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  ADMIN_ROLES,
  AddressInput,
  AdminCreateUserInput,
  Permission,
  Role,
  UpdateProfileInput,
  UserStatus,
} from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { User } from '../../database/schemas/user.schema';
import { AuditService } from '../audit/audit.service';
import { LEGAL_VERSIONS } from '../auth/auth.service';
import { TokenService } from '../auth/token.service';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {}

  // ================================================================ self-service

  async getMe(userId: string) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException();
    return user.toJSON();
  }

  async updateMe(userId: string, input: UpdateProfileInput, meta: RequestMeta) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException();

    if (input.firstName !== undefined) user.firstName = input.firstName;
    if (input.lastName !== undefined) user.lastName = input.lastName;
    if (input.dateOfBirth !== undefined) user.dateOfBirth = input.dateOfBirth;
    if (input.language !== undefined) user.set('preferences.language', input.language);
    if (input.currency !== undefined) user.set('preferences.currency', input.currency);

    if (input.marketingOptIn !== undefined && input.marketingOptIn !== user.preferences?.marketingOptIn) {
      user.set('preferences.marketingOptIn', input.marketingOptIn);
      // Consent history is append-only: grant adds a record, withdrawal stamps revokedAt.
      if (input.marketingOptIn) {
        user.consents.push({ type: 'marketing', version: LEGAL_VERSIONS.privacy, grantedAt: new Date(), ip: meta.ip });
      } else {
        for (const c of user.consents) if (c.type === 'marketing' && !c.revokedAt) c.revokedAt = new Date();
      }
    }
    await user.save();
    return user.toJSON();
  }

  async addAddress(userId: string, input: AddressInput) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException();
    if (user.addresses.length >= 10) throw new BadRequestException({ code: 'ADDRESS_LIMIT', message: 'You can save up to 10 addresses' });
    const makeDefault = input.isDefault || user.addresses.length === 0;
    if (makeDefault) for (const a of user.addresses) a.isDefault = false;
    user.addresses.push({ ...toAddressDoc(input), isDefault: makeDefault });
    await user.save();
    return user.addresses[user.addresses.length - 1];
  }

  async updateAddress(userId: string, addressId: string, input: AddressInput) {
    const user = await this.users.findById(userId);
    const address = user?.addresses.id(addressId);
    if (!user || !address) throw new NotFoundException({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found' });
    if (input.isDefault) for (const a of user.addresses) a.isDefault = false;
    address.set({ ...toAddressDoc(input), isDefault: input.isDefault ?? address.isDefault });
    await user.save();
    return address;
  }

  async deleteAddress(userId: string, addressId: string) {
    const user = await this.users.findById(userId);
    const address = user?.addresses.id(addressId);
    if (!user || !address) throw new NotFoundException({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found' });
    const wasDefault = address.isDefault;
    address.deleteOne();
    if (wasDefault && user.addresses.length) user.addresses[0].isDefault = true;
    await user.save();
  }

  /**
   * Data portability (Rwanda Law 058/2021, GDPR art. 20): everything we hold about the user,
   * as JSON. Later phases add orders, prescriptions, reviews and notifications here.
   */
  async exportData(userId: string, meta: RequestMeta) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException();
    await this.audit.log({ action: 'user.data_export', actorId: userId, entityType: 'user', entityId: userId, meta });
    return {
      exportedAt: new Date().toISOString(),
      profile: user.toJSON(),
      sessions: await this.tokens.listActive(userId),
    };
  }

  /**
   * Right to erasure. Personal identifiers are removed immediately and the account is closed.
   * Orders, invoices and prescription decisions are retained (pseudonymised, linked only by id)
   * because pharmacy and tax law require keeping them.
   */
  async deleteMe(userId: string, meta: RequestMeta) {
    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException();
    if ((ADMIN_ROLES as string[]).includes(user.role)) {
      throw new ForbiddenException({ code: 'STAFF_ACCOUNT', message: 'Staff accounts are closed by a Super Admin' });
    }
    await this.users.updateOne(
      { _id: user._id },
      {
        $set: {
          status: UserStatus.DELETED,
          deletedAt: new Date(),
          firstName: 'Deleted',
          lastName: 'User',
          addresses: [],
          'twoFactor.enabled': false,
        },
        $unset: {
          email: 1,
          phone: 1,
          googleId: 1,
          passwordHash: 1,
          avatarUrl: 1,
          dateOfBirth: 1,
          'twoFactor.secretEnc': 1,
          'security.lastLoginIp': 1,
        },
      },
    );
    await this.tokens.revokeAllForUser(user._id, 'account_deleted');
    await this.audit.log({ action: 'user.delete_self', actorId: userId, entityType: 'user', entityId: userId, meta });
  }

  // ================================================================ admin

  async adminList(q: { role?: string; status?: string; q?: string; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = {};
    if (q.role) filter.role = q.role;
    if (q.status) filter.status = q.status;
    if (q.q) {
      // Anchored, escaped prefix match: can use indexes and can't be turned into a ReDoS.
      const rx = new RegExp('^' + escapeRegex(q.q), 'i');
      filter.$and = [{ $or: [{ email: rx }, { phone: rx }, { firstName: rx }, { lastName: rx }] }];
    }
    Object.assign(filter, cursorFilter(q.cursor));
    const rows = await this.users
      .find(filter)
      .select('firstName lastName email phone role status sellerId createdAt security.lastLoginAt twoFactor.enabled')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    return toPage(rows, q.limit);
  }

  async adminGet(id: string) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    return user.toJSON();
  }

  /** Staff, pharmacists and riders are created by admins. They sign in with phone OTP, then set a password. */
  async adminCreate(input: AdminCreateUserInput, actor: AuthUser, meta: RequestMeta) {
    this.assertCanManageRole(actor, input.role);
    if (input.extraPermissions?.length && !actor.permissions.has(Permission.ADMINS_MANAGE) && actor.role !== Role.SUPER_ADMIN) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only a Super Admin can grant extra permissions' });
    }
    if (input.role === Role.PHARMACIST && !input.sellerId) {
      throw new BadRequestException({ code: 'SELLER_REQUIRED', message: 'A pharmacist must belong to a seller' });
    }
    const user = await this.users.create({
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email,
      phone: input.phone,
      role: input.role,
      sellerId: input.sellerId ? new Types.ObjectId(input.sellerId) : undefined,
      extraPermissions: input.extraPermissions ?? [],
      status: UserStatus.ACTIVE,
    });
    await this.audit.log({
      action: 'admin.user.create',
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'user',
      entityId: user._id,
      changes: { role: input.role, sellerId: input.sellerId, extraPermissions: input.extraPermissions },
      meta,
    });
    return user.toJSON();
  }

  async adminUpdateStatus(targetId: string, status: string, reason: string, actor: AuthUser, meta: RequestMeta) {
    if (targetId === actor.id) throw new ForbiddenException({ code: 'SELF_ACTION', message: 'You cannot change your own status' });
    const target = await this.users.findById(targetId);
    if (!target) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    this.assertCanManageRole(actor, target.role as Role);

    const before = target.status;
    target.status = status as UserStatus;
    target.statusReason = reason;
    await target.save();

    if (status !== UserStatus.ACTIVE) await this.tokens.revokeAllForUser(target._id, `status_${status}`);
    await this.audit.log({
      action: 'admin.user.status',
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'user',
      entityId: target._id,
      changes: { status: { from: before, to: status } },
      metadata: { reason },
      meta,
    });
    return target.toJSON();
  }

  /**
   * Sign in as a customer/seller/pharmacist/rider to reproduce a problem. The session is short
   * (1 h), carries `imp` = the admin's id in every access token, and is fully audited.
   * Staff accounts can never be impersonated.
   */
  async impersonate(targetId: string, actor: AuthUser, meta: RequestMeta) {
    if (actor.impersonatorId) throw new ForbiddenException({ code: 'NESTED_IMPERSONATION', message: 'Already impersonating' });
    const target = await this.users.findById(targetId);
    if (!target) throw new NotFoundException({ code: 'USER_NOT_FOUND', message: 'User not found' });
    if ((ADMIN_ROLES as string[]).includes(target.role)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Staff accounts cannot be impersonated' });
    }
    if (target.status !== UserStatus.ACTIVE) throw new BadRequestException({ code: 'ACCOUNT_INACTIVE', message: 'User is not active' });

    const { sessionId, refreshToken: _rt, ...tokens } = await this.tokens.createSession(target, meta, {
      impersonatorId: actor.id,
      ttlSeconds: 3600,
    });
    await this.audit.log({
      action: 'admin.user.impersonate',
      actorId: actor.id,
      actorRole: actor.role,
      entityType: 'user',
      entityId: target._id,
      metadata: { sessionId },
      meta,
    });
    // No refresh token: impersonation ends when the access token expires.
    return { ...tokens, user: target.toJSON() };
  }

  /** Managing staff accounts needs `admins:manage` (Super Admin only by default). */
  private assertCanManageRole(actor: AuthUser, targetRole: Role) {
    if (actor.role === Role.SUPER_ADMIN) return;
    const isStaff = (ADMIN_ROLES as string[]).includes(targetRole);
    if (isStaff && !actor.permissions.has(Permission.ADMINS_MANAGE)) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only a Super Admin can manage staff accounts' });
    }
  }
}

function toAddressDoc(input: AddressInput) {
  const { location, ...rest } = input;
  return { ...rest, location: location ? { type: 'Point' as const, coordinates: location } : undefined };
}
