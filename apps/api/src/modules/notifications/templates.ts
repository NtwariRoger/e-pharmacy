import { NotificationChannel } from '@ropharma/shared';

type Lang = 'en' | 'rw' | 'fr';
interface Tpl {
  title: string;
  body: string;
}
interface TemplateDef {
  /** Default channels; callers may override. In-app is always written. */
  channels: NotificationChannel[];
  /** Deep link in the web app, e.g. "/orders/{orderId}". */
  link?: string;
  /** Sensitive (health-related) content: SMS/email bodies stay generic, details only in-app. */
  sensitive?: boolean;
  text: Record<Lang, Tpl>;
}

/**
 * Notification texts in English, Kinyarwanda and French. Variables use {name}.
 * Kinyarwanda / French strings should be reviewed by a native speaker before launch.
 * Prescription messages never contain medicine names in SMS/email (health data minimisation).
 */
export const TEMPLATES: Record<string, TemplateDef> = {
  'order.placed': {
    channels: ['in_app', 'email'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Order {orderNumber} received', body: 'Thank you! We received your order {orderNumber} ({total}).' },
      rw: { title: 'Itumiza {orderNumber} ryakiriwe', body: 'Murakoze! Twakiriye itumiza ryanyu {orderNumber} ({total}).' },
      fr: { title: 'Commande {orderNumber} reçue', body: 'Merci ! Nous avons reçu votre commande {orderNumber} ({total}).' },
    },
  },
  'order.paid': {
    channels: ['in_app', 'sms', 'email'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Payment received', body: 'Payment of {total} for order {orderNumber} was received. The pharmacy is preparing it.' },
      rw: { title: 'Ubwishyu bwakiriwe', body: 'Ubwishyu bwa {total} bw’itumiza {orderNumber} bwakiriwe. Farumasi iri kubitegura.' },
      fr: { title: 'Paiement reçu', body: 'Le paiement de {total} pour la commande {orderNumber} a été reçu. La pharmacie la prépare.' },
    },
  },
  'payment.failed': {
    channels: ['in_app', 'sms'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Payment failed', body: 'Payment for order {orderNumber} did not go through. You can try again before {expiresAt}.' },
      rw: { title: 'Kwishyura byanze', body: 'Kwishyura itumiza {orderNumber} ntibyakunze. Mushobora kongera kugerageza mbere ya {expiresAt}.' },
      fr: { title: 'Échec du paiement', body: 'Le paiement de la commande {orderNumber} a échoué. Vous pouvez réessayer avant {expiresAt}.' },
    },
  },
  'order.cancelled': {
    channels: ['in_app', 'sms', 'email'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Order {orderNumber} cancelled', body: 'Your order {orderNumber} was cancelled. Reason: {reason}' },
      rw: { title: 'Itumiza {orderNumber} ryahagaritswe', body: 'Itumiza ryanyu {orderNumber} ryahagaritswe. Impamvu: {reason}' },
      fr: { title: 'Commande {orderNumber} annulée', body: 'Votre commande {orderNumber} a été annulée. Motif : {reason}' },
    },
  },
  'order.refunded': {
    channels: ['in_app', 'sms', 'email'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Refund issued', body: 'We refunded {amount} for order {orderNumber}. It can take a few days to appear.' },
      rw: { title: 'Amafaranga yasubijwe', body: 'Twabasubije {amount} y’itumiza {orderNumber}. Bishobora gufata iminsi mike.' },
      fr: { title: 'Remboursement effectué', body: 'Nous avons remboursé {amount} pour la commande {orderNumber}. Cela peut prendre quelques jours.' },
    },
  },
  'rx.required': {
    channels: ['in_app', 'sms'],
    link: '/orders/{orderId}',
    sensitive: true,
    text: {
      en: { title: 'Prescription needed', body: 'Order {orderNumber} needs a valid prescription. Upload it in the app to continue.' },
      rw: { title: 'Hakenewe urupapuro rwa muganga', body: 'Itumiza {orderNumber} rikeneye urupapuro rwa muganga. Murwohereze muri porogaramu.' },
      fr: { title: 'Ordonnance requise', body: 'La commande {orderNumber} nécessite une ordonnance valide. Téléversez-la dans l’application.' },
    },
  },
  'rx.approved': {
    channels: ['in_app', 'sms'],
    link: '/orders/{orderId}',
    sensitive: true,
    text: {
      en: { title: 'Prescription verified', body: 'A pharmacist verified the prescription for order {orderNumber}.' },
      rw: { title: 'Urupapuro rwa muganga rwemejwe', body: 'Umufarumasiye yemeje urupapuro rwa muganga rw’itumiza {orderNumber}.' },
      fr: { title: 'Ordonnance vérifiée', body: 'Un pharmacien a vérifié l’ordonnance de la commande {orderNumber}.' },
    },
  },
  'rx.rejected': {
    channels: ['in_app', 'sms', 'email'],
    link: '/orders/{orderId}',
    sensitive: true,
    text: {
      en: { title: 'Prescription not accepted', body: 'The pharmacist could not accept the prescription for order {orderNumber}: {reason}' },
      rw: { title: 'Urupapuro rwa muganga ntirwemewe', body: 'Umufarumasiye ntiyemeye urupapuro rw’itumiza {orderNumber}: {reason}' },
      fr: { title: 'Ordonnance refusée', body: 'Le pharmacien n’a pas pu accepter l’ordonnance de la commande {orderNumber} : {reason}' },
    },
  },
  'rx.clarification': {
    channels: ['in_app', 'sms'],
    link: '/orders/{orderId}',
    sensitive: true,
    text: {
      en: { title: 'Pharmacist question', body: 'The pharmacist needs more information about the prescription for order {orderNumber}: {reason}' },
      rw: { title: 'Umufarumasiye afite ikibazo', body: 'Umufarumasiye akeneye ibindi bisobanuro ku rupapuro rw’itumiza {orderNumber}: {reason}' },
      fr: { title: 'Question du pharmacien', body: 'Le pharmacien a besoin de précisions sur l’ordonnance de la commande {orderNumber} : {reason}' },
    },
  },
  'seller.new_order': {
    channels: ['in_app', 'sms', 'email'],
    link: '/seller/orders/{subOrderId}',
    text: {
      en: { title: 'New order {subOrderNumber}', body: 'You have a new order {subOrderNumber} ({total}).' },
      rw: { title: 'Itumiza rishya {subOrderNumber}', body: 'Mufite itumiza rishya {subOrderNumber} ({total}).' },
      fr: { title: 'Nouvelle commande {subOrderNumber}', body: 'Vous avez une nouvelle commande {subOrderNumber} ({total}).' },
    },
  },
  'seller.rx_pending': {
    channels: ['in_app', 'email'],
    link: '/pharmacist/queue',
    text: {
      en: { title: 'Prescription to review', body: 'Order {subOrderNumber} has a prescription waiting for review.' },
      rw: { title: 'Urupapuro rwo gusuzuma', body: 'Itumiza {subOrderNumber} rifite urupapuro rwa muganga rutegereje gusuzumwa.' },
      fr: { title: 'Ordonnance à vérifier', body: 'La commande {subOrderNumber} a une ordonnance en attente de vérification.' },
    },
  },
  'seller.status': {
    channels: ['in_app', 'email'],
    link: '/seller',
    text: {
      en: { title: 'Store application: {status}', body: 'Your store {businessName} is now {status}. {reason}' },
      rw: { title: 'Ubusabe bw’iduka: {status}', body: 'Iduka ryanyu {businessName} ubu ni {status}. {reason}' },
      fr: { title: 'Demande de boutique : {status}', body: 'Votre boutique {businessName} est maintenant {status}. {reason}' },
    },
  },
  'order.status': {
    channels: ['in_app', 'sms'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Order update', body: 'Order {subOrderNumber}: {statusLabel}.' },
      rw: { title: 'Amakuru y’itumiza', body: 'Itumiza {subOrderNumber}: {statusLabel}.' },
      fr: { title: 'Mise à jour de commande', body: 'Commande {subOrderNumber} : {statusLabel}.' },
    },
  },
  'pickup.ready_code': {
    channels: ['sms'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Ready for pickup', body: 'RoPharma: your order {subOrderNumber} is ready for pickup. Show this code at the counter: {code}. Never share it with anyone else.' },
      rw: { title: 'Itumiza ryiteguye', body: 'RoPharma: itumiza {subOrderNumber} ryiteguye gufatwa. Erekana iyi kode kuri farumasi: {code}.' },
      fr: { title: 'Prête à retirer', body: 'RoPharma : votre commande {subOrderNumber} est prête. Présentez ce code au comptoir : {code}.' },
    },
  },
  'delivery.handover_code': {
    channels: ['sms'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Delivery code', body: 'RoPharma: your order {subOrderNumber} is on its way. Give the rider this code on delivery: {code}. Never share it before you receive the package.' },
      rw: { title: 'Kode yo kwakira', body: 'RoPharma: itumiza {subOrderNumber} riri mu nzira. Muhe umumotari iyi kode mumaze kwakira: {code}.' },
      fr: { title: 'Code de livraison', body: 'RoPharma : votre commande {subOrderNumber} est en route. Donnez ce code au livreur à la réception : {code}.' },
    },
  },
  'delivery.assigned': {
    channels: ['in_app', 'sms'],
    link: '/rider/deliveries/{deliveryId}',
    text: {
      en: { title: 'New delivery', body: 'Delivery {subOrderNumber} was assigned to you. Pickup: {pickup}.' },
      rw: { title: 'Ibyo kugeza ku bakiriya', body: 'Mwahawe kugeza {subOrderNumber}. Aho kubifata: {pickup}.' },
      fr: { title: 'Nouvelle livraison', body: 'La livraison {subOrderNumber} vous a été attribuée. Retrait : {pickup}.' },
    },
  },
  'order.delivered': {
    channels: ['in_app', 'email'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Delivered', body: 'Order {subOrderNumber} was delivered. Tell us how it went by leaving a review.' },
      rw: { title: 'Byagezweho', body: 'Itumiza {subOrderNumber} ryabagezeho. Mutubwire uko byagenze.' },
      fr: { title: 'Livrée', body: 'La commande {subOrderNumber} a été livrée. Laissez-nous un avis.' },
    },
  },
  'payout.requested': {
    channels: ['in_app', 'email'],
    link: '/admin/payouts',
    text: {
      en: { title: 'Payout request', body: '{businessName} requested a payout of {amount}.' },
      rw: { title: 'Gusaba kwishyurwa', body: '{businessName} yasabye kwishyurwa {amount}.' },
      fr: { title: 'Demande de versement', body: '{businessName} a demandé un versement de {amount}.' },
    },
  },
  'payout.status': {
    channels: ['in_app', 'sms', 'email'],
    link: '/seller/wallet',
    text: {
      en: { title: 'Payout {status}', body: 'Your payout of {amount} is {status}. {reason}' },
      rw: { title: 'Kwishyurwa: {status}', body: 'Kwishyurwa kwanyu kwa {amount} ni {status}. {reason}' },
      fr: { title: 'Versement {status}', body: 'Votre versement de {amount} est {status}. {reason}' },
    },
  },
  'inventory.alert': {
    channels: ['in_app', 'email'],
    link: '/seller/inventory',
    text: {
      en: { title: 'Stock alert', body: '{lowStock} product(s) low on stock, {nearExpiry} batch(es) expiring within {days} days.' },
      rw: { title: 'Imenyesha ry’ububiko', body: 'Ibicuruzwa {lowStock} biri hafi gushira, ibyiciro {nearExpiry} birangira mu minsi {days}.' },
      fr: { title: 'Alerte de stock', body: '{lowStock} produit(s) en stock faible, {nearExpiry} lot(s) expirant sous {days} jours.' },
    },
  },
  'recall.notice': {
    channels: ['in_app', 'sms', 'email'],
    link: '/orders/{orderId}',
    text: {
      en: { title: 'Important: product recall', body: '{productName} (batch {batchNumbers}) you bought has been recalled: {reason}. Stop using it and contact the pharmacy.' },
      rw: { title: 'Icyitonderwa: igicuruzwa cyagaruwe', body: '{productName} (icyiciro {batchNumbers}) mwaguze cyagaruwe: {reason}. Muhagarike kugikoresha.' },
      fr: { title: 'Important : rappel de produit', body: '{productName} (lot {batchNumbers}) que vous avez acheté est rappelé : {reason}. Cessez de l’utiliser.' },
    },
  },
};

export function renderTemplate(key: string, lang: string, vars: Record<string, unknown>): { title: string; body: string; link?: string } {
  const def = TEMPLATES[key];
  if (!def) return { title: key, body: '' };
  const t = def.text[(lang as Lang) in def.text ? (lang as Lang) : 'en'];
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => (vars[k] === undefined || vars[k] === null ? '' : String(vars[k])));
  return { title: fill(t.title), body: fill(t.body).trim(), link: def.link ? fill(def.link) : undefined };
}
