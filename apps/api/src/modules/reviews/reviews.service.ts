import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { OrderStatus } from '@ropharma/shared';
import { AuthUser } from '../../common/auth/auth-user';
import { cursorFilter, toPage } from '../../common/pagination/cursor';
import { ModelName } from '../../database/model-names';
import { Product } from '../../database/schemas/product.schema';
import { Review } from '../../database/schemas/review.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { recomputeRatings } from '../admin/admin-config.service';
import { SellerContextService } from '../sellers/seller-context.service';

/** Verified-purchase reviews: only for a product in one of the reviewer's delivered sub-orders. */
@Injectable()
export class ReviewsService {
  constructor(
    @InjectModel(ModelName.Review) private readonly reviews: Model<Review>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    private readonly sellerCtx: SellerContextService,
  ) {}

  async create(user: AuthUser, input: { productId: string; subOrderId: string; rating: number; title?: string; body?: string }) {
    const sub = await this.subOrders
      .findOne({
        _id: input.subOrderId,
        userId: new Types.ObjectId(user.id),
        'items.productId': new Types.ObjectId(input.productId),
        status: { $in: [OrderStatus.DELIVERED, OrderStatus.COMPLETED, OrderStatus.PARTIALLY_REFUNDED] },
      })
      .select('sellerId')
      .lean();
    if (!sub) throw new ForbiddenException({ code: 'NOT_A_VERIFIED_PURCHASE', message: 'You can review products you received' });
    try {
      const r = await this.reviews.create({
        productId: new Types.ObjectId(input.productId),
        sellerId: sub.sellerId,
        userId: new Types.ObjectId(user.id),
        subOrderId: sub._id,
        rating: input.rating,
        title: input.title,
        body: input.body,
        status: 'published',
      });
      await recomputeRatings(this.reviews, this.products, this.sellers, r.productId, r.sellerId);
      return r.toObject();
    } catch (err) {
      if ((err as { code?: number }).code === 11000) throw new ConflictException({ code: 'ALREADY_REVIEWED', message: 'You already reviewed this purchase' });
      throw err;
    }
  }

  async listForProduct(productId: string, q: { rating?: number; limit: number; cursor?: string }) {
    const filter: Record<string, unknown> = { productId: new Types.ObjectId(productId), status: 'published', ...cursorFilter(q.cursor) };
    if (q.rating) filter.rating = q.rating;
    const rows = await this.reviews
      .find(filter)
      .select('rating title body sellerResponse helpfulCount createdAt userId')
      .populate('userId', 'firstName')
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean();
    // First name + initial only: no full names on public pages.
    const items = rows.map((r: any) => ({ ...r, userId: undefined, author: r.userId?.firstName ?? 'Customer', verifiedPurchase: true }));
    return toPage(items, q.limit);
  }

  async reply(user: AuthUser, reviewId: string, body: string) {
    const store = await this.sellerCtx.requireApprovedSeller(user);
    const r = await this.reviews.findOneAndUpdate(
      { _id: reviewId, sellerId: store._id },
      { $set: { sellerResponse: { body, respondedBy: new Types.ObjectId(user.id), respondedAt: new Date() } } },
      { new: true },
    ).lean();
    if (!r) throw new NotFoundException({ code: 'REVIEW_NOT_FOUND', message: 'Review not found' });
    return r;
  }

  async flag(user: AuthUser, reviewId: string) {
    const r = await this.reviews.updateOne({ _id: reviewId, status: 'published', userId: { $ne: new Types.ObjectId(user.id) } }, { $set: { status: 'flagged' } });
    if (!r.matchedCount) throw new UnprocessableEntityException({ code: 'CANNOT_FLAG', message: 'Cannot flag this review' });
    return { ok: true };
  }
}
