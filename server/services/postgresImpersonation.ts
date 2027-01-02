import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../auth';
import type { PostgresAuthSession } from '../persistence/postgresAuthRepository';
import type { PostgresUserCredential } from '../persistence/postgresUserCredentialRepository';

type CredentialReader = Pick<
  { findCredentialsById(userId: string): Promise<PostgresUserCredential | null> },
  'findCredentialsById'
>;
type SessionCreator = Pick<
  { createSession(input: { id: string; userId: string; issuedAt: string; expiresAt: string; impersonatedBy?: string | null; impersonatorSessionId?: string | null }): Promise<PostgresAuthSession> },
  'createSession'
>;

export class PostgresImpersonationError extends Error {
  constructor(
    message: string,
    readonly code: 'FORBIDDEN' | 'NOT_FOUND' | 'INACTIVE' | 'LOCKED',
  ) {
    super(message);
    this.name = 'PostgresImpersonationError';
  }
}

export interface PostgresImpersonationResult {
  token: string;
  user: {
    id: string;
    username: string;
    email: string;
    fullName: string;
    role: string;
    phone: string;
    photoUrl: string;
    signatureUrl: string;
    designation: string;
    schoolId?: string;
    departmentId?: string;
    photoLocked: boolean;
    createdAt: string;
    lastLogin?: string;
  };
  session: PostgresAuthSession;
}

/**
 * Creates a durable target-user session while preserving the Super Admin
 * identity in both the JWT claim and auth_sessions.impersonated_by.
 */
export async function createPostgresImpersonationSession(
  actor: Pick<PostgresUserCredential, 'id' | 'role' | 'email'>,
  targetUserId: string,
  actorSessionId: string,
  dependencies: { credentials: CredentialReader; auth: SessionCreator },
  now = new Date(),
): Promise<PostgresImpersonationResult> {
  if (actor.role !== 'SUPER_ADMIN') {
    throw new PostgresImpersonationError('Only a Super Admin may impersonate another account.', 'FORBIDDEN');
  }
  const cleanActorSessionId = typeof actorSessionId === 'string' ? actorSessionId.trim() : '';
  if (!cleanActorSessionId) {
    throw new PostgresImpersonationError('A current administrator session is required.', 'FORBIDDEN');
  }
  const cleanTargetId = typeof targetUserId === 'string' ? targetUserId.trim() : '';
  if (!cleanTargetId) {
    throw new PostgresImpersonationError('Target user not found.', 'NOT_FOUND');
  }
  const target = await dependencies.credentials.findCredentialsById(cleanTargetId);
  if (!target) {
    throw new PostgresImpersonationError('Target user not found.', 'NOT_FOUND');
  }
  if (!target.isActive) {
    throw new PostgresImpersonationError('Cannot act as a deactivated user account.', 'INACTIVE');
  }
  if (target.isLocked) {
    throw new PostgresImpersonationError('Cannot act as a locked user account. Unlock the account first.', 'LOCKED');
  }

  const issuedAt = now;
  const expiresAt = new Date(issuedAt.getTime() + 8 * 60 * 60 * 1000);
  const session = await dependencies.auth.createSession({
    id: crypto.randomUUID(),
    userId: target.id,
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    impersonatedBy: actor.id,
    impersonatorSessionId: cleanActorSessionId,
  });
  const token = jwt.sign(
    {
      email: target.email,
      role: target.role,
      fullName: target.fullName,
      impersonatedBy: actor.id,
      impersonatorSessionId: cleanActorSessionId,
    },
    JWT_SECRET,
    {
      algorithm: 'HS256',
      subject: target.id,
      jwtid: session.id,
      expiresIn: '8h',
    },
  );

  return {
    token,
    session,
    user: {
      id: target.id,
      username: '',
      email: target.email,
      fullName: target.fullName,
      role: target.role,
      phone: '',
      photoUrl: '',
      signatureUrl: '',
      designation: '',
      schoolId: target.schoolId || undefined,
      departmentId: target.departmentId || undefined,
      photoLocked: target.role === 'STUDENT',
      createdAt: target.createdAt,
      lastLogin: target.lastLogin || undefined,
    },
  };
}
