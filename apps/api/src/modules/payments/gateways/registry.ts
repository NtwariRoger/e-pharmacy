import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PaymentProvider } from '@ropharma/shared';
import { simulatorEnabled } from '../../../config/env';
import { AirtelGateway } from './airtel.gateway';
import { FlutterwaveGateway } from './flutterwave.gateway';
import { GatewayConfigService } from './gateway-config.service';
import { MomoGateway } from './momo.gateway';
import { PaypalGateway } from './paypal.gateway';
import { StripeGateway } from './stripe.gateway';
import {
  DisburseContext,
  InitiateContext,
  InitiateResult,
  PaymentGateway,
  RefundContext,
  StatusResult,
  WebhookResult,
} from './types';

/**
 * Stand-in for a gateway without credentials (development, tests, demos). It never moves money:
 * payments stay pending until someone calls POST /payments/:id/simulate (non-production only).
 * Refunds and payouts "succeed" immediately.
 */
export class SimulatedGateway implements PaymentGateway {
  readonly currencies = 'any' as const;
  constructor(readonly provider: PaymentProvider) {}
  async isConfigured() {
    return true;
  }
  async initiate(ctx: InitiateContext): Promise<InitiateResult> {
    return {
      status: 'pending',
      providerReference: `sim_${ctx.idempotencyKey}`,
      instructions: 'SIMULATOR: no real money moves. Complete it with POST /payments/{id}/simulate.',
      providerData: { simulated: true },
    };
  }
  async query(): Promise<StatusResult> {
    return { status: 'pending' };
  }
  async parseWebhook(): Promise<WebhookResult | null> {
    return null;
  }
  async refund(ctx: RefundContext) {
    return { status: 'successful' as const, providerReference: `sim_refund_${ctx.idempotencyKey}` };
  }
  async disburse(ctx: DisburseContext) {
    return { status: 'successful' as const, providerReference: `sim_payout_${ctx.idempotencyKey}` };
  }
  async disbursementStatus() {
    return { status: 'successful' as const };
  }
}

@Injectable()
export class GatewayRegistry {
  private readonly real: Partial<Record<PaymentProvider, PaymentGateway>>;
  private readonly sims = new Map<PaymentProvider, SimulatedGateway>();

  constructor(readonly config: GatewayConfigService) {
    this.real = {
      mtn_momo: new MomoGateway(config),
      airtel_money: new AirtelGateway(config),
      stripe: new StripeGateway(config),
      flutterwave: new FlutterwaveGateway(config),
      paypal: new PaypalGateway(config),
      // Pesapal / DPO: aggregator adapters can be added here; until then they run on the simulator only.
    };
  }

  /** The gateway to use for `provider`: the real one when configured, else the simulator (dev/test). */
  async get(provider: PaymentProvider): Promise<PaymentGateway> {
    const { enabled } = await this.config.get(provider);
    if (!enabled) throw new ServiceUnavailableException({ code: 'PAYMENT_METHOD_DISABLED', message: 'This payment method is currently disabled' });
    const real = this.real[provider];
    if (real && (await real.isConfigured())) return real;
    if (simulatorEnabled()) return this.simulator(provider);
    throw new ServiceUnavailableException({ code: 'PAYMENT_METHOD_UNAVAILABLE', message: 'This payment method is not configured' });
  }

  /** For webhooks: always the real implementation (simulated payments get no webhooks). */
  realGateway(provider: PaymentProvider): PaymentGateway | undefined {
    return this.real[provider];
  }

  simulator(provider: PaymentProvider): SimulatedGateway {
    let s = this.sims.get(provider);
    if (!s) this.sims.set(provider, (s = new SimulatedGateway(provider)));
    return s;
  }

  isSimulated(gw: PaymentGateway): gw is SimulatedGateway {
    return gw instanceof SimulatedGateway;
  }
}
