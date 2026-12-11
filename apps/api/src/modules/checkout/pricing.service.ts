import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  applyBps,
  CheckoutInput,
  convertMinor,
  CurrencyCode,
  FulfillmentType,
  OrderStatus,
  PaymentProvider,
  ProductStatus,
  SellerStatus,
} from '@ropharma/shared';
import { distanceMeters } from '../../common/geo';
import { ModelName } from '../../database/model-names';
import { Cart } from '../../database/schemas/cart.schema';
import { Category } from '../../database/schemas/category.schema';
import { Coupon } from '../../database/schemas/coupon.schema';
import { DeliveryZone } from '../../database/schemas/delivery-zone.schema';
import { Order } from '../../database/schemas/order.schema';
import { Product } from '../../database/schemas/product.schema';
import { Seller } from '../../database/schemas/seller.schema';
import { User } from '../../database/schemas/user.schema';
import { SettingsService } from '../settings/settings.service';

type Lean<T> = T & { _id: Types.ObjectId };

export interface QuoteLine {
  product: Lean<Product>;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  /** Commission rate for this line (seller > category > global). */
  commissionBps: number;
  /** VAT rate for this line; prices are VAT-inclusive, so VAT is the included portion. */
  vatBps: number;
  couponEligible: boolean;
}

export interface QuoteGroup {
  seller: Lean<Seller>;
  lines: QuoteLine[];
  subtotal: number;
  /** Goods discount (coupon) + delivery discount (free-delivery coupon). */
  discount: number;
  goodsDiscount: number;
  deliveryFee: number;
  deliveryDiscount: number;
  tax: number;
  total: number;
  commissionBps: number;
  commission: number;
  sellerNet: number;
  distanceMeters?: number;
  requiresPrescription: boolean;
  coldChain: boolean;
}

export interface Quote {
  currency: CurrencyCode;
  fulfillmentType: FulfillmentType;
  groups: QuoteGroup[];
  subtotal: number;
  discountTotal: number;
  deliveryFeeTotal: number;
  taxTotal: number;
  grandTotal: number;
  requiresPrescription: boolean;
  shippingAddress?: Record<string, any>;
  zone?: Lean<DeliveryZone>;
  coupon?: { id: Types.ObjectId; code: string; discount: number };
  couponError?: { code: string; message: string };
  paymentMethods: PaymentProvider[];
  scheduledFor?: Date;
  display?: { currency: CurrencyCode; fxRate: number; grandTotal: number | null };
}

const CANCELLED = [OrderStatus.CANCELLED, OrderStatus.REJECTED];
const ONLINE_METHODS: PaymentProvider[] = ['mtn_momo', 'airtel_money', 'stripe', 'flutterwave', 'paypal'];

/**
 * Turns the user's cart into a priced, validated quote: one group per seller (= one sub-order).
 * Used read-only by POST /checkout/quote and, inside the order transaction, by POST /checkout/place,
 * so the customer is charged exactly what the quote showed (re-validated at that moment).
 *
 * Money rules:
 *   - Prices are VAT-inclusive (consumer pricing); `tax` reports the VAT included, for invoices.
 *   - Delivery fee per sub-order = zone.base + zone.perKm × km(seller → customer), free above
 *     zone.freeAbove (sub-order subtotal). Delivery fees go to the platform (it runs the riders).
 *   - Commission = effective rate × (goods subtotal − goods discount). sellerNet is what the
 *     seller's wallet is credited after delivery (Phase 3 escrow).
 */
@Injectable()
export class PricingService {
  constructor(
    @InjectModel(ModelName.Cart) private readonly carts: Model<Cart>,
    @InjectModel(ModelName.User) private readonly users: Model<User>,
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.Seller) private readonly sellers: Model<Seller>,
    @InjectModel(ModelName.Category) private readonly categories: Model<Category>,
    @InjectModel(ModelName.DeliveryZone) private readonly zones: Model<DeliveryZone>,
    @InjectModel(ModelName.Coupon) private readonly coupons: Model<Coupon>,
    @InjectModel(ModelName.Order) private readonly orders: Model<Order>,
    private readonly settings: SettingsService,
  ) {}

  async buildQuote(
    userId: string,
    input: CheckoutInput,
    opts: { session?: ClientSession; strictCoupon?: boolean } = {},
  ): Promise<Quote> {
    const session = opts.session ?? null;
    const uid = new Types.ObjectId(userId);

    const cart = await this.carts.findOne({ userId: uid }).session(session).lean();
    if (!cart?.items.length) throw new BadRequestException({ code: 'CART_EMPTY', message: 'Your cart is empty' });

    const user = await this.users.findById(uid).select('dateOfBirth addresses').session(session).lean();
    if (!user) throw new ForbiddenException();

    const productIds = cart.items.map((i) => i.productId);
    const products = await this.products.find({ _id: { $in: productIds } }).session(session).lean<Lean<Product>[]>();
    const productById = new Map(products.map((p) => [p._id.toString(), p]));
    const sellers = await this.sellers
      .find({ _id: { $in: [...new Set(products.map((p) => p.sellerId.toString()))] } })
      .select('businessName slug status location settings commissionBps address')
      .session(session)
      .lean<Lean<Seller>[]>();
    const sellerById = new Map(sellers.map((s) => [s._id.toString(), s]));
    const categories = await this.categories
      .find({ _id: { $in: [...new Set(products.map((p) => p.categoryId.toString()))] } })
      .select('commissionBps vatBps')
      .session(session)
      .lean();
    const categoryById = new Map(categories.map((c) => [c._id.toString(), c]));

    const [policy, defaultCommission, defaultVat, codEnabled] = await Promise.all([
      this.settings.get('rx.controlled_substances_policy'),
      this.settings.get('commission.default_bps'),
      this.settings.get('tax.vat_bps'),
      this.settings.get('payments.cod_enabled'),
    ]);

    // ---- validate lines and group by seller
    const groups = new Map<string, QuoteGroup>();
    for (const item of cart.items) {
      const p = productById.get(item.productId.toString());
      const seller = p ? sellerById.get(p.sellerId.toString()) : undefined;
      const ref = { productId: item.productId.toString(), name: p?.name };
      if (!p || p.status !== ProductStatus.ACTIVE) {
        throw new UnprocessableEntityException({ code: 'PRODUCT_UNAVAILABLE', message: `${p?.name ?? 'An item'} is no longer available`, ...ref });
      }
      if (!seller || seller.status !== SellerStatus.APPROVED) {
        throw new UnprocessableEntityException({ code: 'SELLER_UNAVAILABLE', message: `${p.name} is not currently sold`, ...ref });
      }
      if (p.isControlled && policy === 'block') {
        throw new UnprocessableEntityException({ code: 'NOT_SOLD_ONLINE', message: `${p.name} cannot be ordered online`, ...ref });
      }
      if (item.quantity > (p.stock?.available ?? 0)) {
        throw new ConflictException({ code: 'INSUFFICIENT_STOCK', message: `Only ${p.stock?.available ?? 0} × ${p.name} available`, ...ref });
      }
      this.assertAge(p, user.dateOfBirth ?? undefined, ref);

      const cat = categoryById.get(p.categoryId.toString());
      const line: QuoteLine = {
        product: p,
        quantity: item.quantity,
        unitPrice: p.price,
        lineTotal: p.price * item.quantity,
        commissionBps: seller.commissionBps ?? cat?.commissionBps ?? defaultCommission,
        vatBps: cat?.vatBps ?? defaultVat,
        couponEligible: false,
      };
      const key = seller._id.toString();
      const g = groups.get(key) ?? this.emptyGroup(seller);
      g.lines.push(line);
      g.subtotal += line.lineTotal;
      // "extra_verification" policy: controlled items need a prescription like Rx items.
      g.requiresPrescription ||= p.isRx || (p.isControlled ?? false);
      g.coldChain ||= p.coldChain ?? false;
      groups.set(key, g);
    }

    // ---- fulfilment: address, zone, delivery fees
    const fulfillmentType = input.fulfillmentType as FulfillmentType;
    let shippingAddress: Record<string, any> | undefined;
    let zone: Lean<DeliveryZone> | undefined;

    if (fulfillmentType === 'delivery') {
      shippingAddress = this.resolveAddress(user, input);
      const point = shippingAddress.location?.coordinates as number[] | undefined;
      if (!point) {
        throw new UnprocessableEntityException({ code: 'ADDRESS_LOCATION_REQUIRED', message: 'Drop a pin on the map so we can find your delivery zone' });
      }
      const found = await this.zones
        .findOne({ isActive: true, area: { $geoIntersects: { $geometry: { type: 'Point', coordinates: point } } } })
        .sort({ priority: -1 })
        .session(session)
        .lean<Lean<DeliveryZone>>();
      if (!found) throw new UnprocessableEntityException({ code: 'OUTSIDE_DELIVERY_AREA', message: 'We do not deliver to this address yet. Choose pharmacy pickup instead.' });
      zone = found;

      for (const g of groups.values()) {
        if (g.seller.settings?.deliveryEnabled === false) {
          throw new UnprocessableEntityException({ code: 'SELLER_NO_DELIVERY', message: `${g.seller.businessName} offers pickup only`, sellerId: g.seller._id });
        }
        if (g.coldChain && !zone.coldChainAvailable) {
          throw new UnprocessableEntityException({ code: 'COLD_CHAIN_UNAVAILABLE', message: 'Temperature-sensitive items cannot be delivered to this area. Choose pickup.' });
        }
        const sellerPoint = g.seller.location?.coordinates;
        g.distanceMeters = sellerPoint ? distanceMeters(sellerPoint, point) : undefined;
        const km = Math.ceil((g.distanceMeters ?? 0) / 1000);
        const free = (zone.fee?.freeAbove ?? 0) > 0 && g.subtotal >= (zone.fee?.freeAbove ?? 0);
        g.deliveryFee = free ? 0 : (zone.fee?.base ?? 0) + (zone.fee?.perKm ?? 0) * km;
      }
    } else {
      for (const g of groups.values()) {
        if (!g.seller.settings?.pickupEnabled) {
          throw new UnprocessableEntityException({ code: 'PICKUP_UNAVAILABLE', message: `${g.seller.businessName} does not offer pickup`, sellerId: g.seller._id });
        }
      }
    }

    // ---- coupon
    let coupon: Quote['coupon'];
    let couponError: Quote['couponError'];
    if (input.couponCode) {
      try {
        coupon = await this.applyCoupon(uid, input.couponCode, [...groups.values()], session);
      } catch (err) {
        if (opts.strictCoupon || !(err instanceof HttpException)) throw err;
        const body = err.getResponse() as { code: string; message: string };
        couponError = { code: body.code, message: body.message };
      }
    }

    // ---- per-group totals
    for (const g of groups.values()) {
      const lineCommission = g.lines.reduce((n, l) => n + applyBps(l.lineTotal, l.commissionBps), 0);
      g.commissionBps = g.subtotal ? Math.round((lineCommission * 10_000) / g.subtotal) : 0;
      g.discount = g.goodsDiscount + g.deliveryDiscount;
      g.commission = applyBps(g.subtotal - g.goodsDiscount, g.commissionBps);
      g.sellerNet = g.subtotal - g.goodsDiscount - g.commission;
      g.tax = g.lines.reduce((n, l) => n + Math.round((l.lineTotal * l.vatBps) / (10_000 + l.vatBps)), 0);
      g.total = g.subtotal - g.goodsDiscount + g.deliveryFee - g.deliveryDiscount;
    }

    const list = [...groups.values()];
    const sum = (f: (g: QuoteGroup) => number) => list.reduce((n, g) => n + f(g), 0);
    const grandTotal = sum((g) => g.total);

    const paymentMethods = [...ONLINE_METHODS];
    if (codEnabled && (fulfillmentType === 'pickup' || zone?.codEnabled)) paymentMethods.push('cod');

    let display: Quote['display'];
    if (input.displayCurrency && input.displayCurrency !== 'RWF') {
      const rates = await this.settings.get('currency.rates');
      const to = input.displayCurrency as CurrencyCode;
      const converted = convertMinor(grandTotal, 'RWF', to, rates);
      display = { currency: to, fxRate: rates[to] ?? 0, grandTotal: converted };
    }

    return {
      currency: 'RWF',
      fulfillmentType,
      groups: list,
      subtotal: sum((g) => g.subtotal),
      discountTotal: sum((g) => g.discount),
      deliveryFeeTotal: sum((g) => g.deliveryFee),
      taxTotal: sum((g) => g.tax),
      grandTotal,
      requiresPrescription: list.some((g) => g.requiresPrescription),
      shippingAddress,
      zone,
      coupon,
      couponError,
      paymentMethods,
      scheduledFor: input.scheduledFor,
      display,
    };
  }

  /** Public shape of a quote (no internal commission data). */
  serialize(q: Quote) {
    return {
      currency: q.currency,
      fulfillmentType: q.fulfillmentType,
      subtotal: q.subtotal,
      discountTotal: q.discountTotal,
      deliveryFeeTotal: q.deliveryFeeTotal,
      taxIncluded: q.taxTotal,
      grandTotal: q.grandTotal,
      requiresPrescription: q.requiresPrescription,
      coupon: q.coupon ? { code: q.coupon.code, discount: q.coupon.discount } : null,
      couponError: q.couponError ?? null,
      paymentMethods: q.paymentMethods,
      zone: q.zone ? { name: q.zone.name, code: q.zone.code, estimatedMinutes: q.zone.estimatedMinutes } : null,
      shippingAddress: q.shippingAddress ?? null,
      scheduledFor: q.scheduledFor ?? null,
      display: q.display ?? null,
      sellers: q.groups.map((g) => ({
        sellerId: g.seller._id,
        name: g.seller.businessName,
        slug: g.seller.slug,
        subtotal: g.subtotal,
        discount: g.discount,
        deliveryFee: g.deliveryFee,
        total: g.total,
        distanceMeters: g.distanceMeters ?? null,
        requiresPrescription: g.requiresPrescription,
        coldChain: g.coldChain,
        items: g.lines.map((l) => ({
          productId: l.product._id,
          name: l.product.name,
          strength: l.product.strength,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          lineTotal: l.lineTotal,
          isRx: l.product.isRx,
        })),
      })),
    };
  }

  // ---------------------------------------------------------------- helpers

  private emptyGroup(seller: Lean<Seller>): QuoteGroup {
    return {
      seller, lines: [], subtotal: 0, discount: 0, goodsDiscount: 0, deliveryFee: 0, deliveryDiscount: 0,
      tax: 0, total: 0, commissionBps: 0, commission: 0, sellerNet: 0, requiresPrescription: false, coldChain: false,
    };
  }

  private assertAge(p: Lean<Product>, dob: Date | undefined, ref: object) {
    const minAge = p.minAge ?? 0;
    if (!minAge) return;
    if (!dob) {
      throw new ForbiddenException({ code: 'AGE_VERIFICATION_REQUIRED', message: `Add your date of birth to buy ${p.name} (${minAge}+)`, ...ref });
    }
    const now = new Date();
    let age = now.getFullYear() - dob.getFullYear();
    if (now.getMonth() < dob.getMonth() || (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate())) age--;
    if (age < minAge) throw new ForbiddenException({ code: 'AGE_RESTRICTED', message: `${p.name} is restricted to ${minAge}+`, ...ref });
  }

  private resolveAddress(user: { addresses?: any[] }, input: CheckoutInput): Record<string, any> {
    if (input.addressId) {
      const a = user.addresses?.find((x) => x._id?.toString() === input.addressId);
      if (!a) throw new BadRequestException({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found' });
      const { _id, isDefault, ...rest } = a;
      return rest;
    }
    const { location, isDefault, ...rest } = input.address!;
    return { ...rest, ...(location ? { location: { type: 'Point', coordinates: location } } : {}) };
  }

  /** Validates the coupon, marks eligible lines and spreads the discount over sub-orders. */
  private async applyCoupon(uid: Types.ObjectId, code: string, groups: QuoteGroup[], session: ClientSession | null) {
    const fail = (c: string, message: string) => new UnprocessableEntityException({ code: c, message });
    const now = new Date();
    const coupon = await this.coupons.findOne({ code: code.toUpperCase(), isActive: true }).session(session).lean();
    if (!coupon || coupon.startsAt > now || coupon.endsAt <= now) throw fail('COUPON_INVALID', 'This code is invalid or has expired');
    if (coupon.currency !== 'RWF') throw fail('COUPON_INVALID', 'This code cannot be used for this order');
    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) throw fail('COUPON_EXHAUSTED', 'This code has been fully redeemed');

    const notCancelled = { status: { $nin: CANCELLED } };
    if (coupon.firstOrderOnly && (await this.orders.exists({ userId: uid, ...notCancelled }).session(session))) {
      throw fail('COUPON_FIRST_ORDER_ONLY', 'This code is for your first order only');
    }
    const uses = await this.orders.countDocuments({ userId: uid, couponId: coupon._id, ...notCancelled }).session(session);
    if (uses >= (coupon.perUserLimit ?? 1)) throw fail('COUPON_ALREADY_USED', 'You have already used this code');

    const catIds = new Set(coupon.categoryIds.map(String));
    const prodIds = new Set(coupon.productIds.map(String));
    let eligibleTotal = 0;
    const eligibleByGroup = new Map<QuoteGroup, number>();
    for (const g of groups) {
      if (coupon.sellerId && coupon.sellerId.toString() !== g.seller._id.toString()) continue;
      for (const l of g.lines) {
        const ok =
          (coupon.appliesToRx || !l.product.isRx) &&
          (!catIds.size || l.product.categoryPath.some((c) => catIds.has(c.toString()))) &&
          (!prodIds.size || prodIds.has(l.product._id.toString()));
        if (!ok) continue;
        l.couponEligible = true;
        eligibleTotal += l.lineTotal;
        eligibleByGroup.set(g, (eligibleByGroup.get(g) ?? 0) + l.lineTotal);
      }
    }
    if (!eligibleTotal) throw fail('COUPON_NOT_APPLICABLE', 'This code does not apply to the items in your cart');
    if (eligibleTotal < (coupon.minOrderAmount ?? 0)) {
      throw fail('COUPON_MIN_ORDER', `Spend at least RWF ${coupon.minOrderAmount} on eligible items to use this code`);
    }

    let discount = 0;
    if (coupon.type === 'free_delivery') {
      for (const g of eligibleByGroup.keys()) {
        g.deliveryDiscount = g.deliveryFee;
        discount += g.deliveryFee;
      }
    } else {
      discount = coupon.type === 'percent' ? applyBps(eligibleTotal, coupon.value) : Math.min(coupon.value, eligibleTotal);
      if (coupon.maxDiscountAmount) discount = Math.min(discount, coupon.maxDiscountAmount);
      // Pro-rata across sub-orders; the rounding remainder goes to the last one.
      const entries = [...eligibleByGroup.entries()];
      let given = 0;
      entries.forEach(([g, eligible], i) => {
        const share = i === entries.length - 1 ? discount - given : Math.floor((discount * eligible) / eligibleTotal);
        g.goodsDiscount = Math.min(share, g.subtotal);
        given += share;
      });
    }
    return { id: coupon._id, code: coupon.code, discount };
  }
}
