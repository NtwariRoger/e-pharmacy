/**
 * Seeds a development database with sample data for every role.
 *
 *   npm run seed              # refuses if the database already has users
 *   npm run seed -- --reset   # drops the database first
 *
 * All seeded accounts share the password in SEED_PASSWORD (default "RoPharma2026!").
 * Refuses to run when NODE_ENV=production.
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { Role, SellerStatus, SellerType } from '@ropharma/shared';
import { encrypt } from '../common/crypto/crypto';
import { env } from '../config/env';
import { DatabaseModule } from '../database/database.module';
import { ModelName } from '../database/model-names';
import { PasswordService } from '../modules/auth/password.service';
import { LEGAL_VERSIONS } from '../modules/auth/auth.service';

@Module({ imports: [DatabaseModule], providers: [PasswordService] })
class SeedModule {}

const days = (n: number) => new Date(Date.now() + n * 86_400_000);

async function seed() {
  if (env().NODE_ENV === 'production') throw new Error('Refusing to seed a production database');
  const reset = process.argv.includes('--reset');

  const app = await NestFactory.createApplicationContext(SeedModule, { logger: ['error', 'warn'] });
  const conn = app.get<Connection>(getConnectionToken());
  const M = <T = any>(name: string) => app.get<Model<T>>(getModelToken(name));
  const passwords = app.get(PasswordService);

  if (reset) {
    await conn.dropDatabase();
    console.log(`Dropped database "${conn.name}"`);
  } else if (await M(ModelName.User).estimatedDocumentCount()) {
    console.log('Database already has users. Run with --reset to start over.');
    await app.close();
    return;
  }
  await Promise.all(Object.values(conn.models).map((m) => m.init()));

  const password = process.env.SEED_PASSWORD ?? 'RoPharma2026!';
  const passwordHash = await passwords.hash(password);
  const now = new Date();
  const consents = [
    { type: 'terms', version: LEGAL_VERSIONS.terms, grantedAt: now },
    { type: 'privacy', version: LEGAL_VERSIONS.privacy, grantedAt: now },
  ];

  // ------------------------------------------------------------------ users (one per role)
  const Users = M(ModelName.User);
  const mkUser = (role: Role, first: string, last: string, email: string, phone: string, extra: object = {}) =>
    Users.create({
      firstName: first,
      lastName: last,
      email,
      phone,
      role,
      passwordHash,
      emailVerifiedAt: now,
      phoneVerifiedAt: now,
      consents,
      ...extra,
    });

  const superAdmin = await mkUser(Role.SUPER_ADMIN, 'Super', 'Admin', 'superadmin@ropharma.rw', '+250788000100');
  await mkUser(Role.ADMIN, 'Grace', 'Admin', 'admin@ropharma.rw', '+250788000101');
  await mkUser(Role.FINANCE, 'Patrick', 'Finance', 'finance@ropharma.rw', '+250788000102');
  await mkUser(Role.COMPLIANCE, 'Claudine', 'Compliance', 'compliance@ropharma.rw', '+250788000103');
  await mkUser(Role.SUPPORT, 'Samuel', 'Support', 'support@ropharma.rw', '+250788000104');
  await mkUser(Role.CONTENT_MANAGER, 'Diane', 'Content', 'content@ropharma.rw', '+250788000105');

  const kigaliAddress = {
    recipientName: 'Aline Uwase',
    phone: '+250788100001',
    country: 'RW',
    province: 'Kigali City',
    district: 'Gasabo',
    sector: 'Kimihurura',
    line1: 'KG 7 Ave, House 12',
    city: 'Kigali',
    location: { type: 'Point', coordinates: [30.0937, -1.9536] },
    isDefault: true,
  };
  await mkUser(Role.CUSTOMER, 'Aline', 'Uwase', 'aline@example.rw', '+250788100001', {
    addresses: [kigaliAddress],
    dateOfBirth: new Date('1994-05-12'),
  });
  await mkUser(Role.CUSTOMER, 'Eric', 'Mugisha', 'eric@example.rw', '+250788100002', { preferences: { language: 'rw' } });
  await mkUser(Role.CUSTOMER, 'Sophie', 'Martin', 'sophie@example.fr', '+33612345678', {
    preferences: { language: 'fr', currency: 'EUR' },
  });

  // ------------------------------------------------------------------ sellers
  const Sellers = M(ModelName.Seller);
  const pharmacyOwner = await mkUser(Role.SELLER, 'Jean', 'Habimana', 'owner@kigalicentralpharmacy.rw', '+250788200001');
  const supplierOwner = await mkUser(Role.SELLER, 'Marie', 'Ingabire', 'owner@rwandamedsupply.rw', '+250788200002');

  const pharmacy = await Sellers.create({
    ownerUserId: pharmacyOwner._id,
    type: SellerType.PHARMACY,
    businessName: 'Kigali Central Pharmacy',
    slug: 'kigali-central-pharmacy',
    description: 'Community pharmacy in central Kigali. Open 7 days, licensed pharmacist on duty.',
    contact: { email: 'hello@kigalicentralpharmacy.rw', phone: '+250788200001' },
    address: { recipientName: 'Kigali Central Pharmacy', phone: '+250788200001', line1: 'KN 4 Ave', city: 'Kigali', district: 'Nyarugenge', country: 'RW' },
    location: { type: 'Point', coordinates: [30.0619, -1.9441] },
    tin: '102345678',
    businessRegistrationNumber: 'RDB-2019-004512',
    license: { number: 'RFDA-PH-2024-0193', issuer: 'Rwanda FDA', issuedAt: days(-400), expiresAt: days(330) },
    supervisingPharmacist: { fullName: 'Dr. Olivier Nkurunziza', licenseNumber: 'NPC-PH-1182', phone: '+250788200003' },
    payoutMethods: [
      { type: 'mtn_momo', accountName: 'Kigali Central Pharmacy', accountNumberEnc: encrypt('250788200001'), accountNumberLast4: '0001', isDefault: true },
    ],
    status: SellerStatus.APPROVED,
    submittedAt: days(-30),
    reviewedBy: superAdmin._id,
    reviewedAt: days(-28),
  });
  await Users.updateOne({ _id: pharmacyOwner._id }, { sellerId: pharmacy._id });

  const supplier = await Sellers.create({
    ownerUserId: supplierOwner._id,
    type: SellerType.SUPPLIER,
    businessName: 'Rwanda Med Supply Ltd',
    slug: 'rwanda-med-supply',
    description: 'Medical devices and consumables for clinics and households.',
    contact: { email: 'sales@rwandamedsupply.rw', phone: '+250788200002' },
    location: { type: 'Point', coordinates: [30.1044, -1.9706] },
    tin: '109876543',
    businessRegistrationNumber: 'RDB-2021-009981',
    license: { number: 'RFDA-WS-2025-0044', issuer: 'Rwanda FDA', issuedAt: days(-90), expiresAt: days(640) },
    status: SellerStatus.PENDING_REVIEW,
    submittedAt: days(-2),
  });
  await Users.updateOne({ _id: supplierOwner._id }, { sellerId: supplier._id });

  const pharmacist = await mkUser(Role.PHARMACIST, 'Olivier', 'Nkurunziza', 'pharmacist@kigalicentralpharmacy.rw', '+250788200003', {
    sellerId: pharmacy._id,
  });
  await Sellers.updateOne({ _id: pharmacy._id }, { 'supervisingPharmacist.userId': pharmacist._id });
  await mkUser(Role.RIDER, 'Emmanuel', 'Niyonzima', 'rider@ropharma.rw', '+250788300001');

  // ------------------------------------------------------------------ categories
  const Categories = M(ModelName.Category);
  const top = await Categories.insertMany([
    { name: 'Prescription Medicines', slug: 'prescription-medicines', rxByDefault: true, sortOrder: 1, icon: 'pill', vatBps: 0, translations: { rw: { name: 'Imiti yandikirwa na muganga' }, fr: { name: 'Médicaments sur ordonnance' } } },
    { name: 'Over-the-Counter Medicines', slug: 'otc-medicines', sortOrder: 2, icon: 'tablets', vatBps: 0, translations: { rw: { name: 'Imiti itangwa nta rupapuro' }, fr: { name: 'Médicaments sans ordonnance' } } },
    { name: 'Medical Devices', slug: 'medical-devices', sortOrder: 3, icon: 'stethoscope', vatBps: 1800, translations: { fr: { name: 'Dispositifs médicaux' } } },
    { name: 'First Aid & Wound Care', slug: 'first-aid', sortOrder: 4, icon: 'bandage', vatBps: 1800, translations: { fr: { name: 'Premiers secours' } } },
    { name: 'Personal Care & Hygiene', slug: 'personal-care', sortOrder: 5, icon: 'soap', vatBps: 1800, translations: { fr: { name: 'Soins personnels' } } },
    { name: 'Vitamins & Supplements', slug: 'vitamins-supplements', sortOrder: 6, icon: 'leaf', vatBps: 1800, translations: { fr: { name: 'Vitamines et compléments' } } },
    { name: 'Mother & Baby Care', slug: 'mother-baby', sortOrder: 7, icon: 'baby', vatBps: 1800, translations: { fr: { name: 'Mère et bébé' } } },
    { name: 'Medical Equipment & Consumables', slug: 'equipment-consumables', sortOrder: 8, icon: 'syringe', vatBps: 1800, translations: { fr: { name: 'Équipement et consommables' } } },
  ]);
  const cat = Object.fromEntries(top.map((c: any) => [c.slug, c]));
  const child = (parent: any, name: string, slug: string, extra: object = {}) =>
    Categories.create({ name, slug, parentId: parent._id, ancestors: [parent._id], rxByDefault: parent.rxByDefault, ...extra });
  const antibiotics = await child(cat['prescription-medicines'], 'Antibiotics', 'antibiotics');
  const diabetes = await child(cat['prescription-medicines'], 'Diabetes Care', 'diabetes-care');
  const painRelief = await child(cat['otc-medicines'], 'Pain & Fever', 'pain-fever');
  const monitors = await child(cat['medical-devices'], 'Monitors & Meters', 'monitors-meters');

  // ------------------------------------------------------------------ brands (fictional)
  const Brands = M(ModelName.Brand);
  const [kivu, akagera, virunga, nyungwe] = await Brands.insertMany([
    { name: 'Kivu Pharma', slug: 'kivu-pharma', manufacturer: 'Kivu Pharmaceuticals Ltd', countryOfOrigin: 'RW' },
    { name: 'Akagera Health', slug: 'akagera-health', manufacturer: 'Akagera Health Products', countryOfOrigin: 'KE' },
    { name: 'Virunga Medical', slug: 'virunga-medical', manufacturer: 'Virunga Medical Devices', countryOfOrigin: 'UG' },
    { name: 'Nyungwe Labs', slug: 'nyungwe-labs', manufacturer: 'Nyungwe Laboratories', countryOfOrigin: 'RW' },
  ]);

  // ------------------------------------------------------------------ products + batches
  const Products = M(ModelName.Product);
  const Batches = M(ModelName.InventoryBatch);
  const path = (c: any) => [c._id, ...(c.ancestors ?? [])];
  const productSeeds = [
    {
      sku: 'PCM-500-20', name: 'Paracetamol 500 mg Tablets', slug: 'paracetamol-500mg-20', genericName: 'Paracetamol', brand: kivu, category: painRelief,
      dosageForm: 'tablet', strength: '500 mg', packSize: '20 tablets', price: 1200, isRx: false,
      activeIngredients: [{ name: 'Paracetamol', strength: '500 mg' }],
      usage: 'Adults: 1–2 tablets every 4–6 hours. Max 8 tablets in 24 hours.', sideEffects: 'Rare: skin rash, liver damage on overdose.',
      contraindications: 'Severe liver disease.', storageConditions: 'Store below 30°C, dry place.',
      batches: [{ batchNumber: 'KP24-0912', expiryDate: days(400), quantity: 300 }, { batchNumber: 'KP24-0410', expiryDate: days(20), quantity: 40 }],
    },
    {
      sku: 'AMX-500-21', name: 'Amoxicillin 500 mg Capsules', slug: 'amoxicillin-500mg-21', genericName: 'Amoxicillin', brand: akagera, category: antibiotics,
      dosageForm: 'capsule', strength: '500 mg', packSize: '21 capsules', price: 4500, isRx: true,
      activeIngredients: [{ name: 'Amoxicillin trihydrate', strength: '500 mg' }],
      usage: 'As prescribed. Complete the full course.', sideEffects: 'Diarrhoea, nausea, rash.',
      contraindications: 'Penicillin allergy.', storageConditions: 'Store below 25°C.',
      batches: [{ batchNumber: 'AH25-0133', expiryDate: days(540), quantity: 120 }],
    },
    {
      sku: 'IBU-400-24', name: 'Ibuprofen 400 mg Tablets', slug: 'ibuprofen-400mg-24', genericName: 'Ibuprofen', brand: nyungwe, category: painRelief,
      dosageForm: 'tablet', strength: '400 mg', packSize: '24 tablets', price: 2000, isRx: false, minAge: 12,
      activeIngredients: [{ name: 'Ibuprofen', strength: '400 mg' }],
      usage: 'Take with food. 1 tablet up to 3 times daily.', sideEffects: 'Stomach upset, heartburn.',
      contraindications: 'Stomach ulcers, third trimester of pregnancy.', storageConditions: 'Store below 30°C.',
      batches: [{ batchNumber: 'NL24-7781', expiryDate: days(300), quantity: 200 }, { batchNumber: 'NL23-1102', expiryDate: days(-5), quantity: 15, status: 'expired' }],
    },
    {
      sku: 'INS-GLA-100', name: 'Insulin Glargine 100 IU/ml Pen', slug: 'insulin-glargine-pen', genericName: 'Insulin glargine', brand: akagera, category: diabetes,
      dosageForm: 'injection', strength: '100 IU/ml', packSize: '1 × 3 ml pen', price: 28000, isRx: true, coldChain: true,
      activeIngredients: [{ name: 'Insulin glargine', strength: '100 IU/ml' }],
      usage: 'Once daily subcutaneous injection, as prescribed.', sideEffects: 'Hypoglycaemia, injection-site reactions.',
      contraindications: 'Hypoglycaemia.', storageConditions: 'Refrigerate 2–8°C. Do not freeze.',
      batches: [{ batchNumber: 'AH25-INS-07', expiryDate: days(200), quantity: 25 }],
    },
    {
      sku: 'VTC-1000-30', name: 'Vitamin C 1000 mg Effervescent', slug: 'vitamin-c-1000mg-30', genericName: 'Ascorbic acid', brand: nyungwe, category: cat['vitamins-supplements'],
      dosageForm: 'tablet', strength: '1000 mg', packSize: '30 tablets', price: 5500, isRx: false,
      activeIngredients: [{ name: 'Ascorbic acid', strength: '1000 mg' }], storageConditions: 'Keep tube closed.',
      batches: [{ batchNumber: 'NL25-VC-01', expiryDate: days(700), quantity: 80 }],
    },
  ];

  const supplierSeeds = [
    {
      sku: 'BPM-ARM-01', name: 'Digital Upper-Arm Blood Pressure Monitor', slug: 'digital-bp-monitor', brand: virunga, category: monitors,
      dosageForm: 'device', packSize: '1 unit', price: 45000, isRx: false, usage: 'Sit for 5 minutes before measuring.',
      batches: [{ batchNumber: 'VM25-BP-220', expiryDate: days(1800), quantity: 30 }],
    },
    {
      sku: 'GLV-NIT-M-100', name: 'Nitrile Examination Gloves (M), 100 pcs', slug: 'nitrile-gloves-m-100', brand: virunga, category: cat['equipment-consumables'],
      dosageForm: 'other', packSize: '100 gloves', price: 9000, isRx: false,
      batches: [{ batchNumber: 'VM25-GL-019', expiryDate: days(1000), quantity: 150 }],
    },
  ];

  const createProducts = async (seller: any, seeds: any[], status: string) => {
    for (const s of seeds) {
      const { batches, brand, category, ...fields } = s;
      const sellable = batches.filter((b: any) => (b.status ?? 'active') === 'active');
      const product = await Products.create({
        ...fields,
        sellerId: seller._id,
        brandId: brand._id,
        brandName: brand.name,
        categoryId: category._id,
        categoryPath: path(category),
        manufacturer: brand.manufacturer,
        currency: 'RWF',
        status,
        images: [{ url: `https://placehold.co/600x600?text=${encodeURIComponent(fields.name)}`, alt: fields.name }],
        stock: {
          available: sellable.reduce((sum: number, b: any) => sum + b.quantity, 0),
          nextExpiry: sellable.map((b: any) => b.expiryDate).sort((a: Date, b: Date) => +a - +b)[0],
        },
      });
      await Batches.insertMany(batches.map((b: any) => ({ ...b, productId: product._id, sellerId: seller._id })));
    }
  };
  await createProducts(pharmacy, productSeeds, 'active');
  await createProducts(supplier, supplierSeeds, 'pending_review');

  // ------------------------------------------------------------------ delivery zones (approximate)
  const Zones = M(ModelName.DeliveryZone);
  await Zones.insertMany([
    {
      name: 'Kigali City', code: 'KGL', priority: 0, codEnabled: true, coldChainAvailable: true,
      area: { type: 'Polygon', coordinates: [[[29.98, -2.08], [30.25, -2.08], [30.25, -1.85], [29.98, -1.85], [29.98, -2.08]]] },
      fee: { base: 1500, perKm: 200, freeAbove: 50000 }, estimatedMinutes: { min: 45, max: 120 },
    },
    {
      name: 'Kigali CBD', code: 'KGL-CBD', priority: 10, codEnabled: true, coldChainAvailable: true,
      area: { type: 'Polygon', coordinates: [[[30.04, -1.96], [30.08, -1.96], [30.08, -1.93], [30.04, -1.93], [30.04, -1.96]]] },
      fee: { base: 1000, perKm: 0, freeAbove: 30000 }, estimatedMinutes: { min: 30, max: 60 },
    },
    {
      name: 'Musanze Town', code: 'MSZ', priority: 0, codEnabled: false,
      area: { type: 'Polygon', coordinates: [[[29.6, -1.52], [29.66, -1.52], [29.66, -1.47], [29.6, -1.47], [29.6, -1.52]]] },
      fee: { base: 3000, perKm: 300 }, estimatedMinutes: { min: 120, max: 360 },
    },
  ]);

  // ------------------------------------------------------------------ settings
  await M(ModelName.Setting).insertMany([
    { key: 'commission.default_bps', group: 'finance', value: 1000, description: 'Platform commission when no category/seller override (10 %)' },
    { key: 'tax.vat_bps', group: 'finance', value: 1800, description: 'Standard VAT rate (18 %)' },
    { key: 'inventory.min_days_to_expiry', group: 'inventory', value: 30, description: 'Batches expiring within this many days are not sold' },
    { key: 'inventory.near_expiry_alert_days', group: 'inventory', value: 90 },
    { key: 'rx.controlled_substances_policy', group: 'compliance', value: 'block', description: '"block" or "extra_verification"' },
    { key: 'rx.prescription_validity_days', group: 'compliance', value: 180 },
    { key: 'payments.cod_enabled', group: 'payments', value: true },
    { key: 'payments.escrow_release_days_after_delivery', group: 'payments', value: 2 },
    { key: 'payouts.min_amount', group: 'finance', value: 5000, description: 'Smallest payout a seller can request (RWF)' },
    { key: 'currency.default', group: 'currency', value: 'RWF' },
    { key: 'currency.rates', group: 'currency', value: { base: 'RWF', USD: 0.00069, EUR: 0.00063, KES: 0.089, UGX: 2.55, TZS: 1.85 }, description: 'Display-only FX rates; charges are always in RWF' },
    { key: 'platform.maintenance_mode', group: 'platform', value: false },
    { key: 'platform.languages', group: 'platform', value: ['en', 'rw', 'fr'] },
  ]);

  // ------------------------------------------------------------------ coupons
  await M(ModelName.Coupon).insertMany([
    {
      code: 'WELCOME10', description: '10 % off your first order (max RWF 5,000), OTC items only',
      type: 'percent', value: 1000, maxDiscountAmount: 5000, minOrderAmount: 5000,
      startsAt: days(-1), endsAt: days(365), firstOrderOnly: true, perUserLimit: 1, createdBy: superAdmin._id,
    },
    {
      code: 'FREESHIP', description: 'Free delivery from Kigali Central Pharmacy', type: 'free_delivery', value: 0,
      sellerId: pharmacy._id, startsAt: days(-1), endsAt: days(90), perUserLimit: 3, usageLimit: 500, createdBy: superAdmin._id,
    },
  ]);

  // ------------------------------------------------------------------ content (CMS)
  const content = await M(ModelName.User).findOne({ role: Role.CONTENT_MANAGER }).select('_id').lean<{ _id: unknown }>();
  const page = (type: string, slug: string, title: Record<string, string>, body: Record<string, string>, extra: object = {}) => ({
    type, slug, title, body, status: 'published', publishedAt: days(-7), authorId: content?._id, updatedBy: content?._id, ...extra,
  });
  await M(ModelName.CmsPage).insertMany([
    page('page', 'about', { en: 'About RoPharma', rw: 'Ibyerekeye RoPharma', fr: 'À propos de RoPharma' }, {
      en: 'RoPharma connects you with **licensed pharmacies** across Rwanda. Every prescription medicine is checked by a registered pharmacist before it is dispensed.',
      rw: 'RoPharma iguhuza na **farumasi zemewe** mu Rwanda hose. Buri muti usaba urupapuro rwa muganga ugenzurwa n’umufarumasiye wemewe mbere yo gutangwa.',
      fr: 'RoPharma vous met en relation avec des **pharmacies agréées** partout au Rwanda. Chaque médicament sur ordonnance est vérifié par un pharmacien avant sa délivrance.',
    }),
    page('legal', 'terms', { en: 'Terms of Service' }, { en: '_Placeholder terms of service. Replace with text reviewed by your legal counsel before launch._' }),
    page('legal', 'privacy', { en: 'Privacy Policy' }, {
      en: '_Placeholder privacy policy. Replace with text reviewed by counsel, covering Rwanda Law No. 058/2021 on the protection of personal data and privacy._',
    }),
    page('faq', 'how-do-prescriptions-work', { en: 'How do prescription orders work?', rw: 'Gutumiza imiti isaba urupapuro rwa muganga bikorwa bite?', fr: 'Comment fonctionnent les commandes sur ordonnance ?' }, {
      en: 'Upload a clear photo or PDF of your prescription at checkout. A pharmacist reviews it, usually within 30 minutes during opening hours. If it cannot be approved, you are refunded in full.',
    }, { position: 1 }),
    page('faq', 'delivery-code', { en: 'What is the delivery code?' }, {
      en: 'When your order leaves the pharmacy we send you a 6-digit code by SMS. Give it to the rider only once you have the package. It proves the right person received the order.',
    }, { position: 2 }),
    page('health_tip', 'malaria-prevention', { en: 'Five ways to prevent malaria', rw: 'Uburyo butanu bwo kwirinda malariya', fr: 'Cinq façons de prévenir le paludisme' }, {
      en: '1. Sleep under an insecticide-treated net every night.\n2. Remove standing water around your home.\n3. Use repellent in the evening.\n4. Seek testing quickly if you have a fever.\n5. Complete the full course of any antimalarial treatment.\n\n_This article is general information, not medical advice._',
    }, { tags: ['malaria', 'prevention'] }),
  ]);
  await M(ModelName.Banner).insertMany([
    {
      placement: 'home_hero',
      title: { en: 'Your pharmacy, delivered', rw: 'Farumasi yawe, igusanga aho uri', fr: 'Votre pharmacie, livrée' },
      subtitle: { en: 'Licensed pharmacies, verified prescriptions, delivery across Kigali.' },
      imageUrl: '/images/banners/hero.jpg',
      linkUrl: '/products',
      position: 0,
      createdBy: content?._id,
    },
    {
      placement: 'home_strip',
      title: { en: 'WELCOME10: 10% off your first order' },
      imageUrl: '/images/banners/welcome.jpg',
      linkUrl: '/products?category=otc-medicines',
      endsAt: days(90),
      position: 1,
      createdBy: content?._id,
    },
  ]);

  // ------------------------------------------------------------------ wallets
  const Wallets = M(ModelName.Wallet);
  await Wallets.create({ ownerType: 'platform', ownerId: null, currency: 'RWF' });
  await Wallets.create({ ownerType: 'seller', ownerId: pharmacy._id, currency: 'RWF' });

  await app.close();

  console.log('\nSeed complete. Accounts (password: %s):', password);
  console.table([
    ['super_admin', 'superadmin@ropharma.rw'],
    ['admin', 'admin@ropharma.rw'],
    ['finance', 'finance@ropharma.rw'],
    ['compliance', 'compliance@ropharma.rw'],
    ['support', 'support@ropharma.rw'],
    ['content_manager', 'content@ropharma.rw'],
    ['customer', 'aline@example.rw / +250788100001'],
    ['customer', 'eric@example.rw'],
    ['customer (intl.)', 'sophie@example.fr'],
    ['seller (approved pharmacy)', 'owner@kigalicentralpharmacy.rw'],
    ['seller (pending supplier)', 'owner@rwandamedsupply.rw'],
    ['pharmacist', 'pharmacist@kigalicentralpharmacy.rw'],
    ['rider', 'rider@ropharma.rw'],
  ].map(([role, login]) => ({ role, login })));
}

seed()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
