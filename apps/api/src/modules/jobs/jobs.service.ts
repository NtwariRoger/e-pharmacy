import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { AdminSellersService } from '../admin/admin-sellers.service';
import { OrdersService } from '../checkout/orders.service';
import { InventoryService } from '../inventory/inventory.service';
import { NotificationService } from '../notifications/notification.service';
import { PrescriptionsService } from '../prescriptions/prescriptions.service';
import { QueueService } from '../queue/queue.service';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Housekeeping jobs. Payment polling, escrow release, payout polling and ledger checks are
 * registered by their own services. Every job is idempotent: with QUEUE_DRIVER=inline each
 * instance runs it (redundant but safe); with bullmq one worker runs it.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Jobs');

  constructor(
    private readonly queue: QueueService,
    private readonly orders: OrdersService,
    private readonly inventory: InventoryService,
    private readonly prescriptions: PrescriptionsService,
    private readonly adminSellers: AdminSellersService,
    private readonly notify: NotificationService,
  ) {}

  async onApplicationBootstrap() {
    await this.queue.every('housekeeping', 'reservation-expiry', MINUTE, async () => {
      const n = await this.orders.expireReservations();
      if (n) this.logger.log(`Released stock of ${n} unpaid order(s)`);
    });

    await this.queue.every('housekeeping', 'expiry-sweep', HOUR, async () => {
      const r = await this.inventory.sweepExpiry();
      if (r.expiredBatches || r.productsRefreshed) this.logger.log(`Expiry sweep: ${r.expiredBatches} batch(es) expired, ${r.productsRefreshed} product(s) refreshed`);
    }, 15_000);

    await this.queue.every('housekeeping', 'prescription-expiry', HOUR, async () => {
      const n = await this.prescriptions.expireOld();
      if (n) this.logger.log(`Expired ${n} prescription(s)`);
    }, 30_000);

    await this.queue.every('housekeeping', 'licence-sweep', 6 * HOUR, async () => {
      await this.adminSellers.licenceSweep();
    }, 60_000);

    await this.queue.every('housekeeping', 'inventory-alerts', 24 * HOUR, async () => {
      const rows = await this.inventory.alertDigest();
      for (const r of rows) {
        await this.notify.notifySeller(r.sellerId, 'inventory.alert', { lowStock: r.lowStock, nearExpiry: r.nearExpiry, days: r.days });
      }
      if (rows.length) this.logger.log(`Sent stock alerts to ${rows.length} seller(s)`);
    });
  }
}
