export interface UserNotification {
  data: unknown;
  timestamp: string;
}

export interface User {
  id: number;
  username: string;
  email: string | null;
  holyname: string | null;
  fullname: string;
  phone_number: string | null;
  birthday: string | null;
  holy_birthday: string | null;
  type: string;
  class: string | null;
  avatar: string;
  avatarMimeType: string;
  avatarLocation: string;
  notifications: UserNotification[];
  createdAt: string;
  updatedAt: string;
}

export interface UserWithPassword extends User {
  passwordHash: string;
}

/**
 * Internal record for SSO account resolution. Stripped to `User` before any API response.
 */
export interface SsoUserRecord extends User {
  ssoSubject: string | null;
}

export interface CreateUserInput {
  username: string;
  password: string;
  email?: string;
  holyname?: string;
  fullname: string;
  phone_number?: string;
  birthday?: string;
  holy_birthday?: string;
  class?: string;
}

export interface NewUserRecord {
  username: string;
  passwordHash: string;
  email: string | null;
  holyname: string | null;
  fullname: string;
  phone_number: string | null;
  birthday: string | null;
  holy_birthday: string | null;
  type: string;
  class: string | null;
}

export interface UpdateUserInput {
  username?: string;
  password?: string;
  email?: string | null;
  holyname?: string | null;
  fullname?: string;
  phone_number?: string | null;
  birthday?: string | null;
  holy_birthday?: string | null;
  type?: string;
  class?: string | null;
  sso_link_verified?: boolean;
}

export interface UserPatch {
  username?: string;
  passwordHash?: string;
  email?: string | null;
  holyname?: string | null;
  fullname?: string;
  phone_number?: string | null;
  birthday?: string | null;
  holy_birthday?: string | null;
  type?: string;
  class?: string | null;
  ssoLinkVerified?: boolean;
}

export interface ListUsersQuery {
  page: number;
  limit: number;
  class?: string;
  type?: string;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedUsers {
  items: User[];
  meta: PaginationMeta;
}

export interface LoginInput {
  username: string;
  password: string;
}

export interface LoginResult {
  token: string;
  expiresIn: number;
  user: User;
}
