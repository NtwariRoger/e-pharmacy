'use client';

import { loadStripe, Stripe, StripeElements } from '@stripe/stripe-js';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button } from './ui';

/**
 * Card payment with Stripe's Payment Element: card details go straight from Stripe's iframe to
 * Stripe (we never see them). 3-D Secure is handled by Stripe; the final result reaches the
 * API by webhook, and the order page polls it.
 */
export function StripePay({ publishableKey, clientSecret, returnUrl, onDone }: { publishableKey: string; clientSecret: string; returnUrl: string; onDone: () => void }) {
  const mount = useRef<HTMLDivElement>(null);
  const [stripe, setStripe] = useState<Stripe | null>(null);
  const [elements, setElements] = useState<StripeElements | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadStripe(publishableKey).then((s) => {
      if (!s || cancelled || !mount.current) return;
      const els = s.elements({ clientSecret });
      els.create('payment').mount(mount.current);
      setStripe(s);
      setElements(els);
    });
    return () => {
      cancelled = true;
    };
  }, [publishableKey, clientSecret]);

  const pay = async () => {
    if (!stripe || !elements) return;
    setBusy(true);
    setError('');
    const { error: err } = await stripe.confirmPayment({ elements, confirmParams: { return_url: returnUrl }, redirect: 'if_required' });
    setBusy(false);
    if (err) setError(err.message ?? 'Payment failed');
    else onDone();
  };

  return (
    <div className="space-y-3">
      <div ref={mount} />
      <Alert>{error}</Alert>
      <Button onClick={pay} disabled={!stripe || busy}>
        Pay
      </Button>
    </div>
  );
}
