/**
 * Mongoose model names, used for `ref:` relations and `@InjectModel()`.
 * The physical collection name of each model is set explicitly on its schema
 * (camelCase, as listed in the spec: users, inventoryBatches, subOrders, ...).
 */
export const ModelName = {
  User: 'User',
  Seller: 'Seller',
  Category: 'Category',
  Brand: 'Brand',
  Product: 'Product',
  InventoryBatch: 'InventoryBatch',
  Cart: 'Cart',
  Order: 'Order',
  SubOrder: 'SubOrder',
  Prescription: 'Prescription',
  Payment: 'Payment',
  Transaction: 'Transaction',
  Wallet: 'Wallet',
  LedgerEntry: 'LedgerEntry',
  Payout: 'Payout',
  Delivery: 'Delivery',
  DeliveryZone: 'DeliveryZone',
  Review: 'Review',
  Coupon: 'Coupon',
  Notification: 'Notification',
  AuditLog: 'AuditLog',
  Setting: 'Setting',
  OtpCode: 'OtpCode',
  RefreshSession: 'RefreshSession',
  WebhookEvent: 'WebhookEvent',
  CmsPage: 'CmsPage',
  Banner: 'Banner',
  PushToken: 'PushToken',
} as const;
export type ModelName = (typeof ModelName)[keyof typeof ModelName];
