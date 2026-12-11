'use client';

import { ADMIN_ROLES, Role } from '@ropharma/shared';
import { useRouter } from 'next/navigation';
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, guestId, refreshSession, setAccessToken } from '@/lib/api';
import { Locale, MessageKey, translator } from '@/lib/i18n';

// ---------------------------------------------------------------- language

const I18nContext = createContext<{ locale: Locale; t: (k: MessageKey) => string; setLocale: (l: Locale) => void }>({
  locale: 'en',
  t: translator('en'),
  setLocale: () => undefined,
});

export function useI18n() {
  return useContext(I18nContext);
}

// ---------------------------------------------------------------- auth

export interface Me {
  _id: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  role: Role;
  sellerId?: string;
  preferences?: { language?: Locale };
}

interface LoginResponse {
  status: 'authenticated' | 'two_factor_required' | 'signup_required';
  accessToken?: string;
  challengeToken?: string;
  message?: string;
}

interface AuthState {
  user: Me | null;
  ready: boolean;
  /** Call with the response of any sign-in endpoint. Returns the status for 2FA handling. */
  completeLogin: (r: LoginResponse) => Promise<LoginResponse['status']>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  isAdmin: boolean;
  cartCount: number;
  refreshCart: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside provider');
  return ctx;
}

export function Providers({ children, initialLocale }: { children: ReactNode; initialLocale: Locale }) {
  const router = useRouter();
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [user, setUser] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [cartCount, setCartCount] = useState(0);

  const setLocale = useCallback(
    (l: Locale) => {
      document.cookie = `lang=${l}; path=/; max-age=31536000; samesite=lax`;
      setLocaleState(l);
      if (user) api('/users/me', { method: 'PATCH', body: { language: l } }).catch(() => undefined);
      router.refresh();
    },
    [router, user],
  );

  const refreshCart = useCallback(async () => {
    try {
      const cart = await api<{ itemCount: number }>('/cart');
      setCartCount(cart.itemCount ?? 0);
    } catch {
      setCartCount(0);
    }
  }, []);

  const loadMe = useCallback(async () => {
    try {
      setUser(await api<Me>('/users/me'));
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    (async () => {
      if (await refreshSession()) await loadMe();
      setReady(true);
      await refreshCart();
    })();
  }, [loadMe, refreshCart]);

  const completeLogin = useCallback(
    async (r: LoginResponse) => {
      if (r.status !== 'authenticated' || !r.accessToken) return r.status;
      setAccessToken(r.accessToken);
      await loadMe();
      // Bring the guest cart along.
      await api('/cart/merge', { method: 'POST', body: { guestId: guestId() } }).catch(() => undefined);
      await refreshCart();
      return r.status;
    },
    [loadMe, refreshCart],
  );

  const logout = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    setAccessToken(null);
    setUser(null);
    setCartCount(0);
    router.push('/');
  }, [router]);

  const i18n = useMemo(() => ({ locale, t: translator(locale), setLocale }), [locale, setLocale]);
  const auth = useMemo<AuthState>(
    () => ({
      user,
      ready,
      completeLogin,
      logout,
      reload: loadMe,
      isAdmin: !!user && ADMIN_ROLES.includes(user.role),
      cartCount,
      refreshCart,
    }),
    [user, ready, completeLogin, logout, loadMe, cartCount, refreshCart],
  );

  return (
    <I18nContext.Provider value={i18n}>
      <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
    </I18nContext.Provider>
  );
}
