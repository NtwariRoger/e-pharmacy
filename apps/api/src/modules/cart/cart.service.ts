import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ProductStatus, SellerStatus } from '@ropharma/shared';
import { ModelName } from '../../database/model-names';
import { Cart, CartDocument } from '../../database/schemas/cart.schema';
import { Product } from '../../database/schemas/product.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { SettingsService } from '../settings/settings.service';

/** Who owns the cart: a signed-in user, or a guest identified by a client-generated UUID. */
export interface CartOwner {
  userId?: string;
  guestId?: string;
}

const GUEST_CART_TTL_MS = 30 * 86_400_000;

export type CartIssue = 'unavailable' | 'insufficient_stock' | 'price_changed' | 'not_sold_online';

/**
 * The cart only stores product ids, quantities and the price seen when added. Every read
 * re-prices against the catalog and flags problems (out of stock, price changed...), so what
 * the customer sees is what checkout will charge.
 */
@Injectable()
export class CartService {
  constructor(
    @InjectModel(ModelName.Cart) private readonly carts: Model<Cart>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    private readonly settings: SettingsService,
  ) {}

  private ownerFilter(owner: CartOwner) {
    if (owner.userId) return { userId: new Types.ObjectId(owner.userId) };
    if (owner.guestId) return { guestId: owner.guestId };
    throw new BadRequestException({ code: 'CART_OWNER_REQUIRED', message: 'Sign in or send an X-Guest-Id header' });
  }

  private async load(owner: CartOwner, create: true): Promise<CartDocument>;
  private async load(owner: CartOwner, create: false): Promise<CartDocument | null>;
  private async load(owner: CartOwner, create: boolean) {
    const filter = this.ownerFilter(owner);
    const existing = await this.carts.findOne(filter);
    if (existing || !create) return existing;
    return this.carts.create({
      ...filter,
      items: [],
      expiresAt: owner.userId ? undefined : new Date(Date.now() + GUEST_CART_TTL_MS),
    });
  }

  async view(owner: CartOwner) {
    const cart = await this.load(owner, false);
    return this.hydrate(cart);
  }

  async add(owner: CartOwner, productId: string, quantity: number) {
    const product = await this.purchasable(productId);
    const cart = await this.load(owner, true);
    const line = cart.items.find((i) => i.productId.toString() === productId);
    const newQty = (line?.quantity ?? 0) + quantity;
    this.assertQuantity(product, newQty);
    if (line) {
      line.quantity = newQty;
      line.unitPriceSnapshot = product.price;
    } else {
      cart.items.push({ productId: product._id, sellerId: product.sellerId, quantity: newQty, unitPriceSnapshot: product.price });
    }
    this.touch(cart, owner);
    await cart.save();
    return this.hydrate(cart);
  }

  async update(owner: CartOwner, productId: string, quantity: number) {
    const cart = await this.load(owner, false);
    const line = cart?.items.find((i) => i.productId.toString() === productId);
    if (!cart || !line) throw new NotFoundException({ code: 'CART_LINE_NOT_FOUND', message: 'Item is not in your cart' });
    if (quantity === 0) {
      cart.set('items', cart.items.filter((i) => i.productId.toString() !== productId));
    } else {
      const product = await this.purchasable(productId);
      this.assertQuantity(product, quantity);
      line.quantity = quantity;
      line.unitPriceSnapshot = product.price;
    }
    this.touch(cart, owner);
    await cart.save();
    return this.hydrate(cart);
  }

  async remove(owner: CartOwner, productId: string) {
    await this.carts.updateOne(this.ownerFilter(owner), { $pull: { items: { productId: new Types.ObjectId(productId) } } });
    return this.view(owner);
  }

  async clear(owner: CartOwner) {
    await this.carts.updateOne(this.ownerFilter(owner), { $set: { items: [] }, $unset: { couponCode: 1 } });
  }

  /** After sign-in: move the guest cart's lines into the user's cart. */
  async merge(userId: string, guestId: string) {
    const guest = await this.carts.findOne({ guestId });
    if (!guest?.items.length) return this.view({ userId });
    const cart = await this.load({ userId }, true);
    const products = await this.products
      .find({ _id: { $in: guest.items.map((i) => i.productId) } })
      .select('price stock.available status')
      .lean();
    const byId = new Map(products.map((p) => [p._id.toString(), p]));
    for (const g of guest.items) {
      const p = byId.get(g.productId.toString());
      if (!p || p.status !== ProductStatus.ACTIVE) continue;
      const line = cart.items.find((i) => i.productId.toString() === g.productId.toString());
      const qty = Math.min((line?.quantity ?? 0) + g.quantity, Math.max(p.stock?.available ?? 0, 0), 999);
      if (qty <= 0) continue;
      if (line) line.quantity = qty;
      else cart.items.push({ productId: g.productId, sellerId: g.sellerId, quantity: qty, unitPriceSnapshot: p.price });
    }
    await cart.save();
    await this.carts.deleteOne({ _id: guest._id });
    return this.hydrate(cart);
  }

  // ---------------------------------------------------------------- helpers

  private async purchasable(productId: string) {
    const product = await this.products
      .findOne({ _id: productId, status: ProductStatus.ACTIVE })
      .select('price sellerId stock.available isControlled status')
      .lean();
    if (!product) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found or no longer available' });
    if (product.isControlled && (await this.settings.get('rx.controlled_substances_policy')) === 'block') {
      throw new UnprocessableEntityException({ code: 'NOT_SOLD_ONLINE', message: 'This medicine cannot be ordered online. Visit a pharmacy.' });
    }
    return product;
  }

  private assertQuantity(product: { stock?: { available?: number | null } | null }, quantity: number) {
    const available = product.stock?.available ?? 0;
    if (quantity > 999) throw new BadRequestException({ code: 'QUANTITY_LIMIT', message: 'Maximum 999 per item' });
    if (quantity > available) {
      throw new ConflictException({ code: 'INSUFFICIENT_STOCK', message: `Only ${available} available`, available });
    }
  }

  private touch(cart: CartDocument, owner: CartOwner) {
    if (!owner.userId) cart.expiresAt = new Date(Date.now() + GUEST_CART_TTL_MS);
  }

  /** Re-price lines against the live catalog, group by seller and flag issues. */
  async hydrate(cart: CartDocument | null) {
    const empty = { items: [], sellers: [], itemCount: 0, subtotal: 0, currency: 'RWF', requiresPrescription: false, hasIssues: false };
    if (!cart || !cart.items.length) return empty;

    const ids = cart.items.map((i) => i.productId);
    const [products, policy] = await Promise.all([
      this.products
        .find({ _id: { $in: ids } })
        .select('name slug genericName strength packSize images price currency status stock.available isRx isControlled minAge coldChain sellerId')
        .lean(),
      this.settings.get('rx.controlled_substances_policy'),
    ]);
    const byId = new Map(products.map((p) => [p._id.toString(), p]));
    const sellerIds = [...new Set(products.map((p) => p.sellerId.toString()))];
    const sellers = await this.sellers.find({ _id: { $in: sellerIds } }).select('businessName slug status settings').lean();
    const sellerById = new Map(sellers.map((s) => [s._id.toString(), s]));

    const lines = cart.items.map((i) => {
      const p = byId.get(i.productId.toString());
      const seller = p ? sellerById.get(p.sellerId.toString()) : undefined;
      const issues: CartIssue[] = [];
      const available = p?.stock?.available ?? 0;
      if (!p || p.status !== ProductStatus.ACTIVE || seller?.status !== SellerStatus.APPROVED) issues.push('unavailable');
      else {
        if (p.isControlled && policy === 'block') issues.push('not_sold_online');
        if (i.quantity > available) issues.push('insufficient_stock');
        if (p.price !== i.unitPriceSnapshot) issues.push('price_changed');
      }
      const unitPrice = p?.price ?? i.unitPriceSnapshot;
      return {
        productId: i.productId,
        sellerId: i.sellerId,
        quantity: i.quantity,
        unitPrice,
        previousUnitPrice: issues.includes('price_changed') ? i.unitPriceSnapshot : undefined,
        lineTotal: unitPrice * i.quantity,
        available,
        name: p?.name,
        slug: p?.slug,
        genericName: p?.genericName,
        strength: p?.strength,
        packSize: p?.packSize,
        image: p?.images?.[0],
        isRx: p?.isRx ?? false,
        minAge: p?.minAge ?? 0,
        coldChain: p?.coldChain ?? false,
        issues,
      };
    });

    const groups = new Map<string, { sellerId: string; name?: string; slug?: string; pickupEnabled: boolean; subtotal: number; items: typeof lines }>();
    for (const l of lines) {
      const key = l.sellerId.toString();
      const s = sellerById.get(key);
      const g = groups.get(key) ?? { sellerId: key, name: s?.businessName, slug: s?.slug, pickupEnabled: s?.settings?.pickupEnabled ?? false, subtotal: 0, items: [] };
      g.items.push(l);
      if (!l.issues.includes('unavailable')) g.subtotal += l.lineTotal;
      groups.set(key, g);
    }

    const valid = lines.filter((l) => !l.issues.includes('unavailable'));
    return {
      items: lines,
      sellers: [...groups.values()],
      itemCount: valid.reduce((n, l) => n + l.quantity, 0),
      subtotal: valid.reduce((n, l) => n + l.lineTotal, 0),
      currency: 'RWF',
      requiresPrescription: valid.some((l) => l.isRx),
      hasIssues: lines.some((l) => l.issues.length > 0),
      couponCode: cart.couponCode,
    };
  }
}
