import { Module } from '@nestjs/common';
import { AdminConfigService } from './admin/admin-config.service';
import { AdminOrdersService } from './admin/admin-orders.service';
import { AdminSellersService } from './admin/admin-sellers.service';
import { AdminController, CustomerDisputesController } from './admin/admin.controller';
import { RecallsService } from './admin/recalls.service';
import { ReportsService } from './admin/reports.service';
import { CartController } from './cart/cart.controller';
import { CartService } from './cart/cart.service';
import { AdminCatalogController, CatalogController, SellerCatalogController } from './catalog/catalog.controller';
import { ProductsService } from './catalog/products.service';
import { TaxonomyService } from './catalog/taxonomy.service';
import { CheckoutController } from './checkout/checkout.controller';
import { OrdersService } from './checkout/orders.service';
import { PricingService } from './checkout/pricing.service';
import { AdminCmsController, ContentController } from './cms/cms.controller';
import { CmsService } from './cms/cms.service';
import { DeliveryManagementController, RiderController } from './delivery/delivery.controller';
import { DeliveryService } from './delivery/delivery.service';
import { InventoryService } from './inventory/inventory.service';
import { JobsService } from './jobs/jobs.service';
import { FulfillmentService } from './orders/fulfillment.service';
import { OrderLifecycleService } from './orders/order-lifecycle.service';
import { GatewayConfigService } from './payments/gateways/gateway-config.service';
import { GatewayRegistry } from './payments/gateways/registry';
import { AdminPaymentsController, PaymentsController } from './payments/payments.controller';
import { PaymentsService } from './payments/payments.service';
import { RefundsService } from './payments/refunds.service';
import { SettlementService } from './payments/settlement.service';
import { PayoutsService } from './payouts/payouts.service';
import { PrescriptionsController } from './prescriptions/prescriptions.controller';
import { PrescriptionsService } from './prescriptions/prescriptions.service';
import { ReviewsService } from './reviews/reviews.service';
import { SellerDashboardService } from './sellers/seller-dashboard.service';
import { SellerOrdersService } from './sellers/seller-orders.service';
import { SellerStoreController, StoresController } from './sellers/sellers.controller';
import { SellersService } from './sellers/sellers.service';
import { FilesController } from './storage/files.controller';
import { WalletService } from './wallet/wallet.service';

/**
 * The marketplace domain: catalog, checkout, payments, wallet / escrow, prescriptions, sellers,
 * payouts, delivery, admin, reviews and content. One module so the services, which call each
 * other heavily, share a single DI scope without forwardRef cycles.
 */
@Module({
  controllers: [
    CatalogController,
    SellerCatalogController,
    AdminCatalogController,
    CartController,
    CheckoutController,
    PaymentsController,
    AdminPaymentsController,
    PrescriptionsController,
    SellerStoreController,
    StoresController,
    RiderController,
    DeliveryManagementController,
    AdminController,
    CustomerDisputesController,
    ContentController,
    AdminCmsController,
    FilesController,
  ],
  providers: [
    TaxonomyService,
    ProductsService,
    InventoryService,
    CartService,
    PricingService,
    OrdersService,
    JobsService,
    WalletService,
    GatewayConfigService,
    GatewayRegistry,
    OrderLifecycleService,
    SettlementService,
    FulfillmentService,
    RefundsService,
    PaymentsService,
    PrescriptionsService,
    SellersService,
    SellerOrdersService,
    SellerDashboardService,
    PayoutsService,
    DeliveryService,
    AdminSellersService,
    AdminOrdersService,
    AdminConfigService,
    ReportsService,
    RecallsService,
    ReviewsService,
    CmsService,
  ],
  exports: [InventoryService, OrdersService, ProductsService, WalletService],
})
export class CommerceModule {}
