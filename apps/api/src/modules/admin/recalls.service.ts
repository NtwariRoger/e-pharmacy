import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BatchStatus, OrderStatus, ProductStatus } from '@ropharma/shared';
import { z } from 'zod';
import { recallSchema } from '@ropharma/shared';
import { AuthUser, RequestMeta } from '../../common/auth/auth-user';
import { ModelName } from '../../database/model-names';
import { InventoryBatch } from '../../database/schemas/inventory-batch.schema';
import { Product } from '../../database/schemas/product.schema';
import { SubOrder } from '../../database/schemas/sub-order.schema';
import { TransactionService } from '../../database/transaction.service';
import { AuditService } from '../audit/audit.service';
import { InventoryService } from '../inventory/inventory.service';
import { NotificationService } from '../notifications/notification.service';

/**
 * Product recall (Rwanda FDA notice or manufacturer recall): batches are pulled from sale at
 * once, and every customer who received units from those batches is identified through the
 * FEFO batch allocations stored on each order line, then notified.
 */
@Injectable()
export class RecallsService {
  constructor(
    @InjectModel(ModelName.Product) private readonly products: Model<Product>,
    @InjectModel(ModelName.InventoryBatch) private readonly batches: Model<InventoryBatch>,
    @InjectModel(ModelName.SubOrder) private readonly subOrders: Model<SubOrder>,
    private readonly inventory: InventoryService,
    private readonly tx: TransactionService,
    private readonly audit: AuditService,
    private readonly notify: NotificationService,
  ) {}

  async recall(user: AuthUser, input: z.infer<typeof recallSchema>, meta: RequestMeta) {
    const product = await this.products.findById(input.productId).select('name sellerId genericKey').lean();
    if (!product) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found' });
    const batchDocs = await this.batches.find({ productId: product._id, batchNumber: { $in: input.batchNumbers } }).select('_id batchNumber').lean();
    if (!batchDocs.length) throw new NotFoundException({ code: 'BATCH_NOT_FOUND', message: 'None of these batch numbers exist for this product' });
    const batchIds = batchDocs.map((b) => b._id);

    await this.tx.run(async (session) => {
      await this.batches.updateMany({ _id: { $in: batchIds } }, { $set: { status: BatchStatus.RECALLED, recallReason: input.reason } }, { session });
      if (input.suspendProduct) await this.products.updateOne({ _id: product._id }, { $set: { status: ProductStatus.RECALLED } }, { session });
      await this.inventory.recomputeProductStock(product._id, session);
      await this.audit.log(
        { action: 'product.recall', actorId: user.id, actorRole: user.role, entityType: 'product', entityId: product._id, metadata: { batchNumbers: input.batchNumbers, reason: input.reason, suspendProduct: input.suspendProduct }, meta },
        session,
      );
    });

    const affected = await this.affected(batchIds);
    if (input.notifyCustomers) {
      for (const a of affected) {
        await this.notify.notify(a.userId, 'recall.notice', {
          orderId: a.orderId,
          productName: product.name,
          batchNumbers: input.batchNumbers.join(', '),
          reason: input.reason,
        });
      }
    }
    await this.notify.notifySeller(product.sellerId, 'recall.notice', { productName: product.name, batchNumbers: input.batchNumbers.join(', '), reason: input.reason, orderId: '' });
    return { product: { _id: product._id, name: product.name }, batches: batchDocs, affectedOrders: affected.length, affected };
  }

  /** Who received units from these batches (delivered or still in progress). */
  private async affected(batchIds: Types.ObjectId[]) {
    return this.subOrders
      .find({
        'items.batchAllocations.batchId': { $in: batchIds },
        status: { $nin: [OrderStatus.CANCELLED, OrderStatus.REJECTED, OrderStatus.AWAITING_PAYMENT] },
      })
      .select('userId orderId subOrderNumber sellerId status deliveredAt')
      .lean();
  }
}
