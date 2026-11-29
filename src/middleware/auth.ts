import type { NextFunction, Request, Response } from 'express';
import { type AppRole, getUserRole } from '../db/roles.ts';
import type { DbUser } from '../db/schema.ts';
import { getOrCreateUser } from '../db/users.ts';
import { supabaseAdmin } from '../lib/supabase-server.ts';

export interface SupabaseAuthUser {
  id: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown> | null;
}

export interface AuthRequest extends Request {
  user?: SupabaseAuthUser;
  dbUser?: DbUser;
  userRole?: AppRole;
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً للوصول إلى هذه الخدمة' });
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    const { data, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !data.user) {
      throw error ?? new Error('Invalid Supabase token');
    }

    const supabaseUser = data.user;
    const user: SupabaseAuthUser = {
      id: supabaseUser.id,
      email: supabaseUser.email ?? null,
      email_confirmed_at: supabaseUser.email_confirmed_at ?? null,
      user_metadata: supabaseUser.user_metadata ?? null,
    };
    req.user = user;

    const email = user.email || `${user.id}@lokma.local`;
    const metadataName = user.user_metadata?.['name'];
    const name =
      (typeof metadataName === 'string' && metadataName.trim()) || email.split('@')[0];

    req.dbUser = await getOrCreateUser(user.id, name, email);
    req.userRole = await getUserRole(
      user.id,
      user.email,
      Boolean(user.email_confirmed_at)
    );
    next();
  } catch (error) {
    console.error('Error verifying Supabase token or syncing user:', error);
    return res.status(401).json({ error: 'انتهت صلاحية الجلسة أو الرمز غير صالح، يرجى إعادة تسجيل الدخول' });
  }
};

export const requireAdmin = async (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.user?.id) {
    return res.status(401).json({ error: 'يجب تسجيل الدخول أولاً' });
  }

  try {
    // Always re-verify the role directly on the server before executing any admin route
    const role = await getUserRole(
      req.user.id,
      req.user.email,
      Boolean(req.user.email_confirmed_at)
    );
    req.userRole = role;

    if (role !== 'admin') {
      return res.status(403).json({
        error: 'غير مصرح لك بالوصول — هذه العملية مخصصة للمشرفين فقط',
      });
    }

    next();
  } catch (error) {
    console.error('Error verifying admin role:', error);
    return res.status(500).json({ error: 'تعذر التحقق من صلاحيات المشرف' });
  }
};
