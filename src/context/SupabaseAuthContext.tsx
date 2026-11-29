import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import { supabase, testConnection } from '../lib/supabase';
import { AuthMethod, User } from '../types/database';
import {
  evaluatePasswordStrength,
  normalizeEgyptPhone,
  validateEmailAddress,
} from '../utils/authValidation';

export const PRIMARY_ADMIN_EMAIL = 'ahmedgamal21705@gmail.com';

export type SignupRole = 'student' | 'provider' | 'delivery_partner';

export interface LoginReturnTarget {
  view: 'landing' | 'onboarding' | 'student' | 'provider' | 'delivery' | 'events' | 'admin';
  eventId?: string | null;
}

interface SyncedUser {
  id: string;
  name: string;
  email: string;
}

export type ServerUserRole = 'admin' | 'user';

export interface EmailRegisterInput {
  fullName: string;
  email: string;
  password: string;
  phone: string;
  role: SignupRole;
  acceptedTerms: boolean;
}

export interface PhoneRegisterInput {
  fullName: string;
  phone: string;
  password: string;
  role: SignupRole;
  acceptedTerms: boolean;
}

interface PendingPhoneRegistration {
  mode: 'register' | 'login' | 'reset';
  fullName?: string;
  e164Phone: string;
  password?: string;
  role?: SignupRole;
  termsAcceptedAt?: number;
}

export interface SupabaseAuthContextValue {
  supabaseUser: SupabaseUser | null;
  syncedUser: SyncedUser | null;
  userDoc: User | null;
  isAdmin: boolean;
  isVerified: boolean;
  needsEmailVerification: boolean;
  authLoading: boolean;
  signingIn: boolean;
  pendingPhoneOtp: boolean;
  pendingOtpPhoneDisplay: string | null;
  authError: string | null;
  unauthorizedDomainHost: string | null;
  authNotice: string | null;
  supabaseConfigError: string | null;
  clearAuthError: () => void;
  clearAuthNotice: () => void;
  returnTarget: LoginReturnTarget;
  setReturnTarget: (target: LoginReturnTarget) => void;
  signInWithGoogle: (preferredRole?: SignupRole, rememberMe?: boolean) => Promise<boolean>;
  registerWithEmail: (input: EmailRegisterInput) => Promise<boolean>;
  signInWithEmail: (email: string, password: string, rememberMe?: boolean) => Promise<boolean>;
  signInWithPhone: (phone: string, password: string, rememberMe?: boolean) => Promise<boolean>;
  sendPhoneRegistrationOtp: (
    input: PhoneRegisterInput,
    recaptchaContainerId: string
  ) => Promise<boolean>;
  verifyPhoneOtpAndRegister: (otpCode: string) => Promise<boolean>;
  sendPhonePasswordResetOtp: (
    phone: string,
    recaptchaContainerId: string
  ) => Promise<boolean>;
  completePhonePasswordReset: (otpCode: string, newPassword: string) => Promise<boolean>;
  cancelPhoneOtp: () => void;
  resetPassword: (email: string) => Promise<boolean>;
  resendVerificationEmail: () => Promise<boolean>;
  refreshEmailVerification: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

const SupabaseAuthContext = createContext<SupabaseAuthContextValue | undefined>(undefined);

export function isSupabaseAccountVerified(user: SupabaseUser | null): boolean {
  if (!user) return false;
  return Boolean(user.email_confirmed_at || user.phone_confirmed_at);
}

function supabaseErrorInfo(error: unknown): { code: string; message: string } {
  if (typeof error === 'object' && error !== null) {
    const code =
      'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? String((error as { code: string }).code)
        : '';
    const message =
      'message' in error && typeof (error as { message?: unknown }).message === 'string'
        ? String((error as { message: string }).message)
        : '';
    return { code, message };
  }
  if (error instanceof Error) return { code: '', message: error.message };
  return { code: '', message: '' };
}

function mapSupabaseAuthErrorAr(error: unknown): string {
  const { code, message } = supabaseErrorInfo(error);
  const haystack = `${code} ${message}`.toLowerCase();

  if (
    code === 'user_already_exists' ||
    code === 'email_exists' ||
    code === 'phone_exists' ||
    haystack.includes('user already registered') ||
    haystack.includes('already registered') ||
    haystack.includes('already exists')
  ) {
    return 'هذا البريد الإلكتروني مسجل بالفعل. يمكنك تسجيل الدخول أو استعادة كلمة المرور.';
  }
  if (
    code === 'invalid_credentials' ||
    haystack.includes('invalid login credentials') ||
    haystack.includes('invalid credentials') ||
    haystack.includes('user not found')
  ) {
    return 'بيانات الدخول غير صحيحة. تأكد من البريد الإلكتروني أو رقم الهاتف وكلمة المرور.';
  }
  if (code === 'email_not_confirmed' || haystack.includes('email not confirmed')) {
    return 'حسابك غير موثق بعد. يرجى فتح رابط التفعيل المرسل إلى بريدك الإلكتروني قبل متابعة الاستخدام.';
  }
  if (
    code === 'otp_expired' ||
    haystack.includes('otp expired') ||
    haystack.includes('token has expired') ||
    haystack.includes('expired')
  ) {
    return 'انتهت صلاحية رمز التحقق (OTP). يرجى طلب رمز جديد.';
  }
  if (
    code === 'otp_disabled' ||
    haystack.includes('invalid otp') ||
    haystack.includes('invalid token') ||
    haystack.includes('token is invalid') ||
    haystack.includes('verification code') ||
    haystack.includes('invalid verification')
  ) {
    return 'رمز التحقق (OTP) غير صحيح. يرجى التأكد من الأرقام الستة والمحاولة مرة أخرى.';
  }
  if (
    haystack.includes('sms') ||
    haystack.includes('twilio') ||
    haystack.includes('phone provider') ||
    haystack.includes('provider is not enabled')
  ) {
    return 'خدمة إرسال رسائل SMS (OTP) غير مفعّلة بعد في لوحة تحكم Supabase — يجب تفعيل موفر SMS (Twilio) في Authentication → Providers → Phone.';
  }
  if (
    code === 'over_request_rate_limit' ||
    code === 'over_sms_send_rate_limit' ||
    code === 'over_email_send_rate_limit' ||
    haystack.includes('too many requests') ||
    haystack.includes('rate limit') ||
    haystack.includes('request rate limit')
  ) {
    return 'تم إجراء محاولات متكررة كثيرة. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.';
  }
  if (
    code === 'weak_password' ||
    haystack.includes('password should be') ||
    haystack.includes('weak password')
  ) {
    return 'كلمة المرور ضعيفة جداً. يجب أن لا تقل عن 8 أحرف وتجمع بين الأحرف والأرقام.';
  }
  if (haystack.includes('invalid phone') || haystack.includes('phone number')) {
    return 'صيغة رقم الهاتف غير صحيحة. يجب إدخال رقم هاتف مصري صالح بصيغة +20.';
  }
  if (haystack.includes('invalid email') || haystack.includes('email address')) {
    return 'صيغة البريد الإلكتروني غير صحيحة.';
  }
  if (
    haystack.includes('failed to fetch') ||
    haystack.includes('fetch failed') ||
    haystack.includes('network')
  ) {
    return 'تعذر الاتصال بالشبكة أثناء تسجيل الدخول. تأكد من اتصالك بالإنترنت وحاول مرة أخرى.';
  }
  if (haystack.includes('email link is invalid')) {
    return 'رابط التفعيل أو الاستعادة غير صالح أو منتهي الصلاحية. يرجى طلب رابط جديد.';
  }
  if (haystack.includes('identity is already linked') || haystack.includes('already linked')) {
    return 'يوجد حساب مسجل مسبقاً بنفس البريد الإلكتروني أو رقم الهاتف بطريقة دخول مختلفة.';
  }
  if (haystack.includes('signup is disabled') || haystack.includes('signups not allowed')) {
    return 'إنشاء الحسابات الجديدة متوقف حالياً. يرجى التواصل مع إدارة المنصة.';
  }
  if (haystack.includes('user is banned') || haystack.includes('user banned')) {
    return 'تم تعطيل هذا الحساب حالياً. يرجى التواصل مع إدارة المنصة.';
  }
  return code
    ? `حدث خطأ أثناء المصادقة (${code}). يرجى المحاولة مرة أخرى.`
    : 'حدث خطأ أثناء المصادقة. يرجى المحاولة مرة أخرى.';
}

const PENDING_SIGNUP_KEY = 'lokma_pending_signup';

function nowIso(): string {
  return new Date().toISOString();
}

function metaFullName(user: SupabaseUser): string {
  const meta = (user.user_metadata || {}) as Record<string, unknown>;
  const name = meta.full_name ?? meta.name ?? meta.display_name;
  return typeof name === 'string' ? name : '';
}

function userProviders(user: SupabaseUser): string[] {
  const providers = (user.app_metadata as Record<string, unknown> | undefined)?.providers;
  if (Array.isArray(providers)) return providers.map(String);
  const provider = (user.app_metadata as Record<string, unknown> | undefined)?.provider;
  return typeof provider === 'string' ? [provider] : [];
}

export const SupabaseAuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [supabaseUser, setSupabaseUser] = useState<SupabaseUser | null>(null);
  const [syncedUser, setSyncedUser] = useState<SyncedUser | null>(null);
  const [serverRole, setServerRole] = useState<ServerUserRole>('user');
  const [userDoc, setUserDoc] = useState<User | null>(null);
  const [hasAdminDoc, setHasAdminDoc] = useState<boolean>(false);
  const [hasUserRoleAdmin, setHasUserRoleAdmin] = useState<boolean>(false);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [signingIn, setSigningIn] = useState<boolean>(false);
  const [pendingPhoneOtp, setPendingPhoneOtp] = useState<boolean>(false);
  const [pendingOtpPhoneDisplay, setPendingOtpPhoneDisplay] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [unauthorizedDomainHost, setUnauthorizedDomainHost] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [supabaseConfigError, setSupabaseConfigError] = useState<string | null>(null);
  const [returnTarget, setReturnTarget] = useState<LoginReturnTarget>({
    view: 'landing',
    eventId: null,
  });

  const pendingPhoneRef = useRef<PendingPhoneRegistration | null>(null);

  useEffect(() => {
    void testConnection().then((res) => {
      if (!res.ok && res.message) {
        setSupabaseConfigError(res.message);
      }
    });
  }, []);

  const cancelPhoneOtp = useCallback(() => {
    pendingPhoneRef.current = null;
    setPendingPhoneOtp(false);
    setPendingOtpPhoneDisplay(null);
  }, []);

  const getIdToken = useCallback(async (): Promise<string | null> => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    return session?.access_token ?? null;
  }, []);

  const syncUserWithBackend = useCallback(async (user: SupabaseUser): Promise<SyncedUser | null> => {
    try {
      const token = await getIdToken();
      if (!token) {
        setServerRole('user');
        return null;
      }
      const res = await fetch('/api/me', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) {
        setServerRole('user');
        return null;
      }
      const data = await res.json();
      setServerRole(data?.role === 'admin' ? 'admin' : 'user');
      if (data?.user) {
        setSyncedUser(data.user);
        return data.user as SyncedUser;
      }
      return null;
    } catch {
      setServerRole('user');
      return null;
    }
  }, [getIdToken]);

  const refreshUserDoc = useCallback(async (user: SupabaseUser) => {
    try {
      const { data } = await supabase.from('users').select('*').eq('id', user.id).maybeSingle();
      if (!data) {
        setUserDoc(null);
      } else {
        const d = data as Record<string, unknown>;
        setUserDoc({
          id: String(d.id ?? user.id),
          full_name: String(d.full_name ?? ''),
          email: String(d.email ?? ''),
          phone: String(d.phone ?? ''),
          role: (d.role as User['role']) || 'student',
          status: (d.status as User['status']) || 'active',
          auth_method: d.auth_method as AuthMethod | undefined,
          email_verified: typeof d.email_verified === 'boolean' ? d.email_verified : undefined,
          phone_verified: typeof d.phone_verified === 'boolean' ? d.phone_verified : undefined,
          terms_accepted_at:
            typeof d.terms_accepted_at === 'string' ? d.terms_accepted_at : undefined,
          last_login_at: typeof d.last_login_at === 'string' ? d.last_login_at : undefined,
          created_at: String(d.created_at ?? d.createdAt ?? nowIso()),
          updated_at: String(d.updated_at ?? d.updatedAt ?? nowIso()),
        });
      }
    } catch {
      setUserDoc(null);
    }

    try {
      const { data } = await supabase.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
      setHasAdminDoc(Boolean(data));
    } catch {
      setHasAdminDoc(false);
    }

    try {
      const { data } = await supabase
        .from('user_roles')
        .select('role')
        .eq('user_id', user.id)
        .maybeSingle();
      setHasUserRoleAdmin(Boolean(data) && (data as { role?: unknown }).role === 'admin');
    } catch {
      setHasUserRoleAdmin(false);
    }
  }, []);

  const ensuringUsersRef = useRef<Map<string, Promise<void>>>(new Map());

  const ensureSupabaseUserDoc = useCallback(
    async (
      user: SupabaseUser,
      options?: {
        preferredRole?: SignupRole;
        phoneOverride?: string;
        authMethod?: AuthMethod;
        termsAccepted?: boolean;
        recordLogin?: boolean;
      }
    ) => {
      if (!isSupabaseAccountVerified(user)) return;

      const existingPromise = ensuringUsersRef.current.get(user.id);
      if (existingPromise) {
        await existingPromise;
        return;
      }

      const task = (async () => {
        const isPrimaryAdmin =
          Boolean(user.email_confirmed_at) &&
          user.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL;

        let pendingPhone = options?.phoneOverride || user.phone || '';
        let pendingRole: SignupRole = options?.preferredRole || 'student';
        const providers = userProviders(user);
        let pendingAuthMethod: AuthMethod =
          options?.authMethod ||
          (user.phone && !user.email
            ? 'phone'
            : providers.includes('google')
            ? 'google'
            : 'email');
        let pendingTerms = Boolean(options?.termsAccepted);

        try {
          const rawPending = sessionStorage.getItem(PENDING_SIGNUP_KEY);
          if (rawPending) {
            const parsed = JSON.parse(rawPending) as {
              email?: string;
              phone?: string;
              role?: SignupRole;
              acceptedTerms?: boolean;
            };
            const emailMatches =
              parsed.email && user.email
                ? parsed.email.toLowerCase() === user.email.toLowerCase()
                : !parsed.email;
            if (emailMatches) {
              pendingPhone = pendingPhone || parsed.phone || '';
              if (
                parsed.role === 'student' ||
                parsed.role === 'provider' ||
                parsed.role === 'delivery_partner'
              ) {
                pendingRole = parsed.role;
              }
              if (parsed.acceptedTerms) {
                pendingTerms = true;
              }
            }
            sessionStorage.removeItem(PENDING_SIGNUP_KEY);
          }
        } catch {
          // ignore sessionStorage failures
        }

        if (isPrimaryAdmin) {
          try {
            const { data: adminRow } = await supabase
              .from('admins')
              .select('id')
              .eq('id', user.id)
              .maybeSingle();
            if (!adminRow) {
              await supabase.from('admins').insert({
                user_id: user.id,
                email: (user.email || PRIMARY_ADMIN_EMAIL).slice(0, 150),
                created_at: nowIso(),
              });
            }
            setHasAdminDoc(true);
          } catch (err) {
            console.warn('Admin doc ensure skipped:', err);
          }
        }

        try {
          const { data: roleRow } = await supabase
            .from('user_roles')
            .select('user_id')
            .eq('user_id', user.id)
            .maybeSingle();
          if (!roleRow) {
            await supabase.from('user_roles').insert({
              user_id: user.id,
              email: (user.email || `${user.id}@phone.lokma.app`).slice(0, 150),
              role: isPrimaryAdmin ? 'admin' : 'user',
              created_at: nowIso(),
              updated_at: nowIso(),
            });
          }
        } catch (err) {
          console.warn('User role ensure skipped:', err);
        }

        try {
          const { data: existingRow } = await supabase
            .from('users')
            .select('*')
            .eq('id', user.id)
            .maybeSingle();
          if (!existingRow) {
            const safeName = (
              metaFullName(user) ||
              (user.email && !user.email.endsWith('@phone.lokma.app')
                ? user.email.split('@')[0]
                : '') ||
              (pendingPhone ? pendingPhone : 'LOKMA User')
            )
              .trim()
              .slice(0, 120);
            const safeEmail = (user.email || `${user.id}@phone.lokma.app`).slice(0, 150);
            const normalizedPhone = pendingPhone ? normalizeEgyptPhone(pendingPhone) : null;
            const safePhone = normalizedPhone?.ok
              ? normalizedPhone.e164
              : pendingPhone.trim().slice(0, 30);
            const targetRole = isPrimaryAdmin ? 'admin' : pendingRole;

            const { error: insertError } = await supabase.from('users').insert({
              id: user.id,
              full_name: safeName || 'LOKMA User',
              email: safeEmail,
              phone: safePhone,
              role: targetRole,
              status: 'active',
              auth_method: pendingAuthMethod,
              email_verified: Boolean(user.email_confirmed_at),
              phone_verified: Boolean(user.phone_confirmed_at),
              terms_accepted_at: pendingTerms ? nowIso() : null,
              last_login_at: nowIso(),
              created_at: nowIso(),
              updated_at: nowIso(),
            });
            if (insertError) throw insertError;

            if (targetRole === 'student') {
              try {
                const { data: stuRow } = await supabase
                  .from('student_profiles')
                  .select('user_id')
                  .eq('user_id', user.id)
                  .maybeSingle();
                if (!stuRow) {
                  await supabase.from('student_profiles').insert({
                    user_id: user.id,
                    university_id: '',
                    university_name: '',
                    faculty: '',
                    daily_budget: 0,
                    weekly_budget: 0,
                    delivery_location: '',
                    allergen_ids: [],
                    dietary_pref_ids: [],
                    category_prefs: {},
                    created_at: nowIso(),
                    updated_at: nowIso(),
                  });
                }
              } catch (stuErr) {
                console.warn('Student profile ensure skipped:', stuErr);
              }
            }
          } else {
            // Preserve existing role, status, created_at, and profile data; only update verification & login timestamp
            const existingData = existingRow as Record<string, unknown>;
            const updatePayload: Record<string, unknown> = {
              email_verified: Boolean(user.email_confirmed_at),
              phone_verified: Boolean(
                user.phone_confirmed_at || existingData.phone_verified
              ),
              updated_at: nowIso(),
            };
            if (options?.recordLogin) {
              updatePayload.last_login_at = nowIso();
            }
            if (!existingData.phone && user.phone) {
              updatePayload.phone = user.phone.slice(0, 30);
            }
            const { error: updateError } = await supabase
              .from('users')
              .update(updatePayload)
              .eq('id', user.id);
            if (updateError) throw updateError;
          }
        } catch (err) {
          console.warn('User doc ensure skipped:', err);
        }

        await refreshUserDoc(user);
      })();

      ensuringUsersRef.current.set(user.id, task);
      try {
        await task;
      } finally {
        ensuringUsersRef.current.delete(user.id);
      }
    },
    [refreshUserDoc]
  );

  useEffect(() => {
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      const nextUser = session?.user ?? null;
      setSupabaseUser(nextUser);
      if (nextUser) {
        void syncUserWithBackend(nextUser);
        if (isSupabaseAccountVerified(nextUser)) {
          try {
            await ensureSupabaseUserDoc(nextUser);
          } catch (err) {
            console.error('Failed ensuring Supabase user doc:', err);
          }
        }
      } else {
        setSyncedUser(null);
        setServerRole('user');
        setUserDoc(null);
        setHasAdminDoc(false);
        setHasUserRoleAdmin(false);
      }
      setAuthLoading(false);
    });
    return () => subscription.unsubscribe();
  }, [ensureSupabaseUserDoc, syncUserWithBackend]);

  /** Look up a public.users row by E.164 phone. Returns null when no row exists
   *  or when the lookup itself is not permitted (e.g. RLS) — callers must not
   *  treat a lookup failure as proof the phone is free. */
  const findUserByPhone = useCallback(
    async (e164: string): Promise<{ id: string; auth_method?: string | null } | null> => {
      try {
        const { data, error } = await supabase
          .from('users')
          .select('id,auth_method')
          .eq('phone', e164)
          .maybeSingle();
        if (error) {
          console.warn('Phone lookup skipped:', error.message);
          return null;
        }
        return data as { id: string; auth_method?: string | null } | null;
      } catch (err) {
        console.warn('Phone lookup skipped:', err);
        return null;
      }
    },
    []
  );

  const signInWithGoogle = async (
    preferredRole: SignupRole = 'student',
    rememberMe = true
  ): Promise<boolean> => {
    // NOTE: Supabase persists the session in localStorage; there is no
    // per-sign-in session/local persistence switch, so rememberMe is accepted
    // for signature compatibility but has no effect.
    void rememberMe;
    setAuthError(null);
    setUnauthorizedDomainHost(null);
    setAuthNotice(null);
    setSigningIn(true);
    try {
      // Supabase uses a full-page REDIRECT (not a popup). Preserve the pending
      // role/terms in sessionStorage so the post-redirect session can resume
      // profile creation with the chosen role.
      try {
        sessionStorage.setItem(
          PENDING_SIGNUP_KEY,
          JSON.stringify({ role: preferredRole, acceptedTerms: true })
        );
      } catch {
        // ignore storage restrictions
      }
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin },
      });
      if (error) throw error;
      // The browser is being redirected to Google; this resolves only if the
      // redirect did not happen (e.g. blocked). Report success so callers do
      // not show a spurious error while the redirect is in flight.
      return true;
    } catch (error: unknown) {
      console.error('Google Sign-In failed:', error);
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const registerWithEmail = async (input: EmailRegisterInput): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);

    if (!input.acceptedTerms) {
      setAuthError('يجب الموافقة على الشروط والأحكام أولاً لإتمام إنشاء الحساب.');
      return false;
    }

    const trimmedName = input.fullName.trim();
    if (trimmedName.length < 2) {
      setAuthError('يرجى كتابة الاسم بالكامل (حرفين على الأقل).');
      return false;
    }

    const emailCheck = validateEmailAddress(input.email);
    if (!emailCheck.ok) {
      setAuthError(emailCheck.errorAr || 'البريد الإلكتروني غير صالح.');
      return false;
    }

    let normalizedE164Phone = '';
    if (input.phone.trim()) {
      const phoneCheck = normalizeEgyptPhone(input.phone);
      if (!phoneCheck.ok) {
        setAuthError(phoneCheck.errorAr || 'رقم الهاتف المصري غير صالح.');
        return false;
      }
      normalizedE164Phone = phoneCheck.e164;
    }

    const pwCheck = evaluatePasswordStrength(input.password);
    if (!pwCheck.ok) {
      setAuthError(pwCheck.errorAr || 'كلمة المرور لا تستوفي شروط الأمان.');
      return false;
    }

    setSigningIn(true);
    try {
      if (normalizedE164Phone) {
        const existingPhone = await findUserByPhone(normalizedE164Phone);
        if (existingPhone) {
          setAuthError('رقم الهاتف مسجل بالفعل لحساب آخر. يرجى تسجيل الدخول أو استخدام رقم آخر.');
          return false;
        }
      }

      try {
        sessionStorage.setItem(
          PENDING_SIGNUP_KEY,
          JSON.stringify({
            email: emailCheck.normalized,
            phone: normalizedE164Phone,
            role: input.role,
            acceptedTerms: input.acceptedTerms,
          })
        );
      } catch {
        // ignore storage restrictions
      }

      const { data, error } = await supabase.auth.signUp({
        email: emailCheck.normalized,
        password: input.password,
        options: {
          data: { full_name: trimmedName.slice(0, 120) },
          emailRedirectTo: window.location.origin,
        },
      });
      if (error) throw error;
      // Supabase returns a user with no identities when the email is already
      // registered (anti-enumeration), without an error.
      if (data.user && (data.user.identities?.length ?? 0) === 0) {
        setAuthError('هذا البريد الإلكتروني مسجل بالفعل. يمكنك تسجيل الدخول أو استعادة كلمة المرور.');
        return false;
      }
      setAuthNotice(
        'تم إنشاء الحساب وإرسال رابط التفعيل إلى بريدك الإلكتروني. لن يُفعّل الحساب قبل تأكيد البريد الإلكتروني والضغط على "تحققت من بريدي — متابعة".'
      );
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const signInWithEmail = async (
    email: string,
    password: string,
    rememberMe = true
  ): Promise<boolean> => {
    // NOTE: rememberMe has no effect — Supabase always persists the session
    // in localStorage (see signInWithGoogle).
    void rememberMe;
    setAuthError(null);
    setAuthNotice(null);

    const emailCheck = validateEmailAddress(email);
    if (!emailCheck.ok) {
      setAuthError(emailCheck.errorAr || 'صيغة البريد الإلكتروني غير صحيحة.');
      return false;
    }

    setSigningIn(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: emailCheck.normalized,
        password,
      });
      if (error) {
        const { message } = supabaseErrorInfo(error);
        if (message.toLowerCase().includes('email not confirmed')) {
          setAuthNotice(
            'حسابك غير موثق بعد. يرجى فتح رابط التفعيل المرسل إلى بريدك الإلكتروني قبل متابعة الاستخدام.'
          );
          return false;
        }
        throw error;
      }
      if (data.user && !data.user.email_confirmed_at) {
        await supabase.auth.signOut();
        setAuthNotice(
          'حسابك غير موثق بعد. يرجى فتح رابط التفعيل المرسل إلى بريدك الإلكتروني قبل متابعة الاستخدام.'
        );
        return false;
      }
      if (data.user) {
        await ensureSupabaseUserDoc(data.user, {
          authMethod: 'email',
          recordLogin: true,
        });
        await syncUserWithBackend(data.user);
      }
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const signInWithPhone = async (
    phone: string,
    password: string,
    rememberMe = true
  ): Promise<boolean> => {
    // NOTE: rememberMe has no effect — see signInWithGoogle.
    void rememberMe;
    setAuthError(null);
    setAuthNotice(null);

    const phoneCheck = normalizeEgyptPhone(phone);
    if (!phoneCheck.ok) {
      setAuthError(phoneCheck.errorAr || 'رقم الهاتف غير صالح.');
      return false;
    }
    if (!password) {
      setAuthError('يرجى إدخال كلمة المرور.');
      return false;
    }

    setSigningIn(true);
    try {
      const existingPhone = await findUserByPhone(phoneCheck.e164);
      if (!existingPhone) {
        setAuthError('لا يوجد حساب مسجل برقم الهاتف هذا. يمكنك إنشاء حساب جديد الآن.');
        return false;
      }
      if (existingPhone.auth_method && existingPhone.auth_method !== 'phone') {
        setAuthError(
          existingPhone.auth_method === 'google'
            ? 'هذا الرقم مرتبط بحساب مسجل عبر جوجل. يرجى تسجيل الدخول باستخدام زر جوجل.'
            : 'هذا الرقم مرتبط بحساب مسجل بالبريد الإلكتروني. يرجى تسجيل الدخول باستخدام البريد الإلكتروني وكلمة المرور.'
        );
        return false;
      }

      // Supabase supports password sign-in with a phone number directly, so a
      // phone-registered account (password set via updateUser after OTP
      // verification) signs in here with phone + password — exactly the UX
      // AuthView expects (password field, immediate login, no OTP step).
      // verifyPhoneOtpAndRegister additionally supports a pending 'login'
      // mode, so an OTP login can be wired in later without changing this
      // context's public API.
      const { data, error } = await supabase.auth.signInWithPassword({
        phone: phoneCheck.e164,
        password,
      });
      if (error) throw error;
      if (data.user) {
        await ensureSupabaseUserDoc(data.user, {
          phoneOverride: phoneCheck.e164,
          authMethod: 'phone',
          recordLogin: true,
        });
        await syncUserWithBackend(data.user);
      }
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const sendPhoneRegistrationOtp = async (
    input: PhoneRegisterInput,
    recaptchaContainerId: string
  ): Promise<boolean> => {
    // NOTE: Supabase phone OTP needs no reCAPTCHA container (SMS is delivered
    // via the Twilio provider configured in the Supabase dashboard), so
    // recaptchaContainerId is accepted for signature compatibility only.
    void recaptchaContainerId;
    setAuthError(null);
    setAuthNotice(null);

    if (!input.acceptedTerms) {
      setAuthError('يجب الموافقة على الشروط والأحكام أولاً لإتمام إنشاء الحساب.');
      return false;
    }
    const trimmedName = input.fullName.trim();
    if (trimmedName.length < 2) {
      setAuthError('يرجى كتابة الاسم بالكامل (حرفين على الأقل).');
      return false;
    }
    const phoneCheck = normalizeEgyptPhone(input.phone);
    if (!phoneCheck.ok) {
      setAuthError(phoneCheck.errorAr || 'رقم الهاتف غير صالح.');
      return false;
    }
    const pwCheck = evaluatePasswordStrength(input.password);
    if (!pwCheck.ok) {
      setAuthError(pwCheck.errorAr || 'كلمة المرور لا تستوفي شروط الأمان.');
      return false;
    }

    setSigningIn(true);
    try {
      const existingPhone = await findUserByPhone(phoneCheck.e164);
      if (existingPhone) {
        setAuthError('رقم الهاتف مسجل بالفعل لحساب آخر. لا يمكن تسجيل نفس الرقم لأكثر من حساب.');
        return false;
      }

      const { error } = await supabase.auth.signInWithOtp({ phone: phoneCheck.e164 });
      if (error) throw error;
      pendingPhoneRef.current = {
        mode: 'register',
        fullName: trimmedName.slice(0, 120),
        e164Phone: phoneCheck.e164,
        password: input.password,
        role: input.role,
        termsAcceptedAt: Date.now(),
      };
      setPendingPhoneOtp(true);
      setPendingOtpPhoneDisplay(phoneCheck.e164);
      setAuthNotice(`تم إرسال رمز التحقق (OTP) عبر SMS إلى ${phoneCheck.e164}.`);
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const verifyPhoneOtpAndRegister = async (otpCode: string): Promise<boolean> => {
    setAuthError(null);
    const pending = pendingPhoneRef.current;
    if (!pending || (pending.mode !== 'register' && pending.mode !== 'login')) {
      setAuthError('انتهت جلسة التحقق. يرجى طلب رمز OTP جديد.');
      cancelPhoneOtp();
      return false;
    }

    const cleanCode = otpCode.trim();
    if (!/^[0-9]{6}$/.test(cleanCode)) {
      setAuthError('أدخل رمز التحقق المكون من 6 أرقام.');
      return false;
    }

    setSigningIn(true);
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        phone: pending.e164Phone,
        token: cleanCode,
        type: 'sms',
      });
      if (error) throw error;
      const verifiedUser = data.user;
      if (!verifiedUser) {
        setAuthError('تعذر تأكيد رمز التحقق. يرجى طلب رمز جديد.');
        return false;
      }

      if (pending.mode === 'register' && pending.password) {
        // The phone account has no password yet: set it now so the user can
        // later sign in with phone + password (see signInWithPhone).
        const { error: pwError } = await supabase.auth.updateUser({
          password: pending.password,
          data: { full_name: pending.fullName },
        });
        if (pwError) throw pwError;
      }

      await ensureSupabaseUserDoc(verifiedUser, {
        preferredRole: pending.role || 'student',
        phoneOverride: pending.e164Phone,
        authMethod: 'phone',
        termsAccepted: pending.mode === 'register',
        recordLogin: true,
      });
      await syncUserWithBackend(verifiedUser);
      cancelPhoneOtp();
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const sendPhonePasswordResetOtp = async (
    phone: string,
    recaptchaContainerId: string
  ): Promise<boolean> => {
    // NOTE: recaptchaContainerId is accepted for signature compatibility only
    // (see sendPhoneRegistrationOtp).
    void recaptchaContainerId;
    setAuthError(null);
    setAuthNotice(null);

    const phoneCheck = normalizeEgyptPhone(phone);
    if (!phoneCheck.ok) {
      setAuthError(phoneCheck.errorAr || 'رقم الهاتف غير صالح.');
      return false;
    }

    setSigningIn(true);
    try {
      const existingPhone = await findUserByPhone(phoneCheck.e164);
      if (!existingPhone) {
        setAuthError('لا يوجد حساب مسجل برقم الهاتف هذا.');
        return false;
      }
      if (existingPhone.auth_method && existingPhone.auth_method !== 'phone') {
        setAuthError('هذا الحساب مسجل بالبريد الإلكتروني. استخدم خيار استعادة كلمة المرور عبر البريد.');
        return false;
      }

      const { error } = await supabase.auth.signInWithOtp({
        phone: phoneCheck.e164,
        options: { shouldCreateUser: false },
      });
      if (error) throw error;
      pendingPhoneRef.current = {
        mode: 'reset',
        e164Phone: phoneCheck.e164,
      };
      setPendingPhoneOtp(true);
      setPendingOtpPhoneDisplay(phoneCheck.e164);
      setAuthNotice(`تم إرسال رمز استعادة كلمة المرور إلى ${phoneCheck.e164}.`);
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const completePhonePasswordReset = async (
    otpCode: string,
    newPassword: string
  ): Promise<boolean> => {
    setAuthError(null);
    const pending = pendingPhoneRef.current;
    if (!pending || pending.mode !== 'reset') {
      setAuthError('انتهت جلسة التحقق. يرجى طلب رمز OTP جديد.');
      cancelPhoneOtp();
      return false;
    }

    const cleanCode = otpCode.trim();
    if (!/^[0-9]{6}$/.test(cleanCode)) {
      setAuthError('أدخل رمز التحقق المكون من 6 أرقام.');
      return false;
    }

    const pwCheck = evaluatePasswordStrength(newPassword);
    if (!pwCheck.ok) {
      setAuthError(pwCheck.errorAr || 'كلمة المرور الجديدة ضعيفة.');
      return false;
    }

    setSigningIn(true);
    try {
      const { data, error } = await supabase.auth.verifyOtp({
        phone: pending.e164Phone,
        token: cleanCode,
        type: 'sms',
      });
      if (error) throw error;
      const verifiedUser = data.user;
      if (!verifiedUser) {
        setAuthError('تعذر تأكيد رمز التحقق. يرجى طلب رمز جديد.');
        return false;
      }
      const { error: pwError } = await supabase.auth.updateUser({ password: newPassword });
      if (pwError) throw pwError;
      await ensureSupabaseUserDoc(verifiedUser, {
        phoneOverride: pending.e164Phone,
        authMethod: 'phone',
        recordLogin: true,
      });
      await syncUserWithBackend(verifiedUser);
      cancelPhoneOtp();
      setAuthNotice('تم تحديث كلمة المرور بنجاح وتسجيل دخولك.');
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const resetPassword = async (email: string): Promise<boolean> => {
    setAuthError(null);
    setAuthNotice(null);
    const emailCheck = validateEmailAddress(email);
    if (!emailCheck.ok) {
      setAuthError(emailCheck.errorAr || 'أدخل بريدك الإلكتروني أولاً لإرسال رابط استعادة كلمة المرور.');
      return false;
    }
    setSigningIn(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(emailCheck.normalized, {
        redirectTo: window.location.origin,
      });
      if (error) throw error;
      setAuthNotice('تم إرسال رابط إعادة تعيين كلمة المرور إلى بريدك الإلكتروني.');
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const resendVerificationEmail = async (): Promise<boolean> => {
    setAuthError(null);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.email) return false;
    setSigningIn(true);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: user.email,
        options: { emailRedirectTo: window.location.origin },
      });
      if (error) throw error;
      setAuthNotice('تم إعادة إرسال رسالة التفعيل إلى بريدك الإلكتروني.');
      return true;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const refreshEmailVerification = async (): Promise<boolean> => {
    setAuthError(null);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return false;
    setSigningIn(true);
    try {
      setSupabaseUser(user);
      if (user.email_confirmed_at) {
        await ensureSupabaseUserDoc(user, {
          authMethod: 'email',
          recordLogin: true,
        });
        await syncUserWithBackend(user);
        setAuthNotice(null);
        return true;
      }
      setAuthError('لم يتم تأكيد البريد الإلكتروني بعد. افتح رسالة التفعيل في بريدك واضغط على الرابط.');
      return false;
    } catch (error: unknown) {
      setAuthError(mapSupabaseAuthErrorAr(error));
      return false;
    } finally {
      setSigningIn(false);
    }
  };

  const signOutUser = async (): Promise<void> => {
    setAuthError(null);
    setAuthNotice(null);
    cancelPhoneOtp();
    await supabase.auth.signOut();
    setSupabaseUser(null);
    setSyncedUser(null);
    setServerRole('user');
    setUserDoc(null);
    setHasAdminDoc(false);
    setHasUserRoleAdmin(false);
  };

  const isPrimaryAdmin =
    Boolean(supabaseUser?.email_confirmed_at) &&
    supabaseUser?.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL;
  const isAdmin = Boolean(
    isSupabaseAccountVerified(supabaseUser) &&
      (serverRole === 'admin' ||
        isPrimaryAdmin ||
        hasAdminDoc ||
        hasUserRoleAdmin ||
        userDoc?.role === 'admin')
  );
  const isVerified = isSupabaseAccountVerified(supabaseUser);
  const needsEmailVerification = Boolean(supabaseUser && !isVerified);

  return (
    <SupabaseAuthContext.Provider
      value={{
        supabaseUser,
        syncedUser,
        userDoc,
        isAdmin,
        isVerified,
        needsEmailVerification,
        authLoading,
        signingIn,
        pendingPhoneOtp,
        pendingOtpPhoneDisplay,
        authError,
        unauthorizedDomainHost,
        authNotice,
        supabaseConfigError,
        clearAuthError: () => {
          setAuthError(null);
          setUnauthorizedDomainHost(null);
        },
        clearAuthNotice: () => setAuthNotice(null),
        returnTarget,
        setReturnTarget,
        signInWithGoogle,
        registerWithEmail,
        signInWithEmail,
        signInWithPhone,
        sendPhoneRegistrationOtp,
        verifyPhoneOtpAndRegister,
        sendPhonePasswordResetOtp,
        completePhonePasswordReset,
        cancelPhoneOtp,
        resetPassword,
        resendVerificationEmail,
        refreshEmailVerification,
        signOutUser,
        getIdToken,
      }}
    >
      {children}
    </SupabaseAuthContext.Provider>
  );
};

export function useSupabaseAuth(): SupabaseAuthContextValue {
  const ctx = useContext(SupabaseAuthContext);
  if (!ctx) throw new Error('useSupabaseAuth must be used inside SupabaseAuthProvider');
  return ctx;
}
