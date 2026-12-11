import { ForbiddenException, Global, Injectable, Module } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { SellerStatus } from '@ropharma/shared';
import { AuthUser } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { Seller } from '../../database/schemas/seller.schema';

export interface SellerRef {
  _id: Types.ObjectId;
  businessName: string;
  slug: string;
  status: string;
}

/**
 * Resolves "which store is this request acting for?" from the authenticated user.
 * Every seller-scoped query must filter on the id returned here, never on an id from the
 * request: that is what stops one pharmacy from touching another's products or orders.
 */
@Injectable()
export class SellerContextService {
  constructor(@InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>) {}

  async requireSeller(user: AuthUser): Promise<SellerRef> {
    if (!user.sellerId) throw new ForbiddenException({ code: 'NOT_A_SELLER', message: 'Your account is not linked to a store' });
    const seller = await this.sellers
      .findById(user.sellerId)
      .select('businessName slug status')
      .lean<SellerRef>();
    if (!seller) throw new ForbiddenException({ code: 'NOT_A_SELLER', message: 'Your account is not linked to a store' });
    return seller;
  }

  /** Listing and selling require an admin-approved store (spec §5: KYC approval first). */
  async requireApprovedSeller(user: AuthUser): Promise<SellerRef> {
    const seller = await this.requireSeller(user);
    if (seller.status !== SellerStatus.APPROVED) {
      throw new ForbiddenException({
        code: 'SELLER_NOT_APPROVED',
        message: 'Your store must be approved before you can manage listings',
        sellerStatus: seller.status,
      });
    }
    return seller;
  }
}

@Global()
@Module({ providers: [SellerContextService], exports: [SellerContextService] })
export class SellerContextModule {}
