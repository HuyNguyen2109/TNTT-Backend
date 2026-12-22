import type { QueryResultRow } from 'pg';
import { db } from '../../config/database';
import type {
  ListUsersQuery,
  NewUserRecord,
  PaginatedUsers,
  SsoUserRecord,
  User,
  UserNotification,
  UserPatch,
  UserWithPassword,
} from './users.types';

interface UserRow extends QueryResultRow {
  id: number;
  username: string;
  password_hash: string;
  email: string | null;
  holyname: string | null;
  fullname: string;
  phone_number: string | null;
  birthday: string | null;
  holy_birthday: string | null;
  type: string;
  class: string | null;
  avatar: string;
  avatar_mime_type: string;
  avatar_location: string;
  notifications: unknown;
  created_at: Date | string;
  updated_at: Date | string;
}

interface SsoUserRow extends UserRow {
  sso_subject: string | null;
}

const USER_SELECT_COLUMNS = `
  id,
  username,
  password_hash,
  email,
  holyname,
  fullname,
  phone_number,
  birthday::text AS birthday,
  holy_birthday::text AS holy_birthday,
  type,
  class,
  avatar,
  avatar_mime_type,
  avatar_location,
  notifications,
  created_at,
  updated_at
`;

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function parseNotifications(value: unknown): UserNotification[] {
  if (Array.isArray(value)) {
    return value as UserNotification[];
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as UserNotification[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapUserRow(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    holyname: row.holyname,
    fullname: row.fullname,
    phone_number: row.phone_number,
    birthday: row.birthday,
    holy_birthday: row.holy_birthday,
    type: row.type,
    class: row.class,
    avatar: row.avatar,
    avatarMimeType: row.avatar_mime_type,
    avatarLocation: row.avatar_location,
    notifications: parseNotifications(row.notifications),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

function mapUserWithPassword(row: UserRow): UserWithPassword {
  return { ...mapUserRow(row), passwordHash: row.password_hash };
}

function mapSsoUserRecord(row: SsoUserRow): SsoUserRecord {
  return { ...mapUserRow(row), ssoSubject: row.sso_subject };
}

export async function createUser(record: NewUserRecord): Promise<User> {
  const result = await db.query<UserRow>(
    `INSERT INTO users (
       username, password_hash, email, holyname, fullname, phone_number,
       birthday, holy_birthday, type, class, sso_link_verified
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, FALSE)
     RETURNING ${USER_SELECT_COLUMNS}`,
    [
      record.username,
      record.passwordHash,
      record.email,
      record.holyname,
      record.fullname,
      record.phone_number,
      record.birthday,
      record.holy_birthday,
      record.type,
      record.class,
    ],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error('INSERT INTO users did not return a row');
  }
  return mapUserRow(row);
}

export async function findUserById(id: number): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT ${USER_SELECT_COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function findUserCredentialsByUsername(
  username: string,
): Promise<UserWithPassword | null> {
  const result = await db.query<UserRow>(
    `SELECT ${USER_SELECT_COLUMNS} FROM users WHERE username = $1`,
    [username],
  );
  const row = result.rows[0];
  return row ? mapUserWithPassword(row) : null;
}

export async function findUserBySsoSubject(subject: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT ${USER_SELECT_COLUMNS} FROM users WHERE sso_subject = $1 LIMIT 1`,
    [subject],
  );
  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function findSsoLinkableUserByEmail(
  email: string,
): Promise<SsoUserRecord | null> {
  const result = await db.query<SsoUserRow>(
    `SELECT ${USER_SELECT_COLUMNS.trim()}, sso_subject
     FROM users
     WHERE LOWER(email) = LOWER($1) AND sso_link_verified = true
     LIMIT 1`,
    [email],
  );
  const row = result.rows[0];
  return row ? mapSsoUserRecord(row) : null;
}

export async function bindSsoSubject(
  userId: number,
  subject: string,
  verifiedEmail: string,
): Promise<User | null> {
  const result = await db.query<UserRow>(
    `UPDATE users
     SET sso_subject = $1
     WHERE id = $2
       AND (sso_subject IS NULL OR sso_subject = $1)
       AND sso_link_verified = true
       AND LOWER(email) = LOWER($3)
     RETURNING ${USER_SELECT_COLUMNS}`,
    [subject, userId, verifiedEmail],
  );
  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function listUsers(query: ListUsersQuery): Promise<PaginatedUsers> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (query.class !== undefined) {
    params.push(query.class);
    conditions.push(`class = $${params.length}`);
  }
  if (query.type !== undefined) {
    params.push(query.type);
    conditions.push(`type = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limitPlaceholder = params.length + 1;
  const offsetPlaceholder = params.length + 2;
  const offset = (query.page - 1) * query.limit;

  const [countResult, rowsResult] = await Promise.all([
    db.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM users ${whereClause}`,
      params,
    ),
    db.query<UserRow>(
      `SELECT ${USER_SELECT_COLUMNS}
       FROM users
       ${whereClause}
       ORDER BY id ASC
       LIMIT $${limitPlaceholder} OFFSET $${offsetPlaceholder}`,
      [...params, query.limit, offset],
    ),
  ]);

  const total = countResult.rows[0]?.count ?? 0;
  return {
    items: rowsResult.rows.map(mapUserRow),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function updateUser(id: number, patch: UserPatch): Promise<User | null> {
  const columns: Array<[keyof UserPatch, string]> = [
    ['username', 'username'],
    ['passwordHash', 'password_hash'],
    ['email', 'email'],
    ['holyname', 'holyname'],
    ['fullname', 'fullname'],
    ['phone_number', 'phone_number'],
    ['birthday', 'birthday'],
    ['holy_birthday', 'holy_birthday'],
    ['type', 'type'],
    ['class', 'class'],
    ['ssoLinkVerified', 'sso_link_verified'],
  ];

  const assignments: string[] = [];
  const params: unknown[] = [];
  for (const [field, column] of columns) {
    const value = patch[field];
    if (value !== undefined) {
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    }
  }

  if (assignments.length === 0) {
    return findUserById(id);
  }

  params.push(id);
  const result = await db.query<UserRow>(
    `UPDATE users
     SET ${assignments.join(', ')}, updated_at = now()
     WHERE id = $${params.length}
     RETURNING ${USER_SELECT_COLUMNS}`,
    params,
  );
  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function deleteUser(id: number): Promise<boolean> {
  const result = await db.query<{ id: number }>(
    'DELETE FROM users WHERE id = $1 RETURNING id',
    [id],
  );
  return result.rows.length > 0;
}

export async function appendUserNotification(
  id: number,
  notification: UserNotification,
): Promise<User | null> {
  const result = await db.query<UserRow>(
    `UPDATE users
     SET notifications = notifications || $1::jsonb, updated_at = now()
     WHERE id = $2
     RETURNING ${USER_SELECT_COLUMNS}`,
    [JSON.stringify([notification]), id],
  );
  const row = result.rows[0];
  return row ? mapUserRow(row) : null;
}
