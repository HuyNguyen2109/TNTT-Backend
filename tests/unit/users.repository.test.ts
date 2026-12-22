import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/database', () => ({
  db: { query: vi.fn() },
}));

import { db } from '../../src/config/database';
import * as usersRepository from '../../src/modules/users/users.repository';
import type { User } from '../../src/modules/users/users.types';

const baseUser: User = {
  id: 42,
  username: 'alice',
  email: 'alice@example.com',
  holyname: 'Maria',
  fullname: 'Alice Nguyen',
  phone_number: '0900000000',
  birthday: '1996-03-27',
  holy_birthday: '1996-06-29',
  type: 'Member',
  class: 'BD1A',
  avatar: '',
  avatarMimeType: '',
  avatarLocation: '',
  notifications: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const userRow = {
  id: 42,
  username: 'alice',
  password_hash: 'scrypt:salt:hash',
  email: 'alice@example.com',
  holyname: 'Maria',
  fullname: 'Alice Nguyen',
  phone_number: '0900000000',
  birthday: '1996-03-27',
  holy_birthday: '1996-06-29',
  type: 'Member',
  class: 'BD1A',
  avatar: '',
  avatar_mime_type: '',
  avatar_location: '',
  notifications: [],
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  sso_subject: 'subject-123',
};

function mockRows(rows: unknown[]): void {
  vi.mocked(db.query).mockResolvedValue({ rows, rowCount: rows.length } as never);
}

beforeEach(() => {
  vi.mocked(db.query).mockReset();
});

describe('usersRepository SSO lookup', () => {
  it('does not export the removed username lookup', () => {
    expect('findUserByUsername' in usersRepository).toBe(false);
  });

  it('findUserBySsoSubject queries parameterized sso_subject and returns a public user', async () => {
    mockRows([userRow]);

    const user = await usersRepository.findUserBySsoSubject('subject-123');

    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/WHERE sso_subject = \$1 LIMIT 1/),
      ['subject-123'],
    );
    expect(user).toEqual(baseUser);
    expect(user).not.toHaveProperty('passwordHash');
    expect(user).not.toHaveProperty('ssoSubject');
  });

  it('findSsoLinkableUserByEmail filters on eligibility and returns the internal record', async () => {
    mockRows([userRow]);

    const record = await usersRepository.findSsoLinkableUserByEmail('Alice@Example.com');

    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(
        /WHERE LOWER\(email\) = LOWER\(\$1\) AND sso_link_verified = true\s+LIMIT 1/,
      ),
      ['Alice@Example.com'],
    );
    expect(record).toEqual({ ...baseUser, ssoSubject: 'subject-123' });
    expect(record).not.toHaveProperty('passwordHash');
  });

  it('bindSsoSubject atomically binds without touching updated_at', async () => {
    mockRows([userRow]);

    const user = await usersRepository.bindSsoSubject(42, 'subject-123', 'alice@example.com');

    const [sql, params] = vi.mocked(db.query).mock.calls[0]!;
    expect(sql).toMatch(
      /UPDATE users[\s\S]*SET sso_subject = \$1[\s\S]*WHERE id = \$2[\s\S]*AND \(sso_subject IS NULL OR sso_subject = \$1\)[\s\S]*AND sso_link_verified = true[\s\S]*AND LOWER\(email\) = LOWER\(\$3\)/,
    );
    const setClause = sql.match(/SET[\s\S]*?WHERE/)?.[0] ?? '';
    expect(setClause).not.toMatch(/updated_at/);
    expect(params).toEqual(['subject-123', 42, 'alice@example.com']);
    expect(user).toEqual(baseUser);
    expect(user).not.toHaveProperty('passwordHash');
    expect(user).not.toHaveProperty('ssoSubject');
  });

  it('bindSsoSubject returns null when the conditional update matches no row', async () => {
    mockRows([]);

    await expect(
      usersRepository.bindSsoSubject(42, 'subject-123', 'alice@example.com'),
    ).resolves.toBeNull();
  });

  it('createUser inserts public registrations with sso_link_verified = false', async () => {
    mockRows([userRow]);

    const user = await usersRepository.createUser({
      username: 'alice',
      passwordHash: 'scrypt:salt:hash',
      email: 'alice@example.com',
      holyname: 'Maria',
      fullname: 'Alice Nguyen',
      phone_number: '0900000000',
      birthday: '1996-03-27',
      holy_birthday: '1996-06-29',
      type: 'Member',
      class: 'BD1A',
    });

    const [sql, params] = vi.mocked(db.query).mock.calls[0]!;
    expect(sql).toMatch(/INSERT INTO users[\s\S]*sso_link_verified[\s\S]*VALUES[\s\S]*FALSE/);
    expect(params).toHaveLength(10);
    expect(user).toEqual(baseUser);
    expect(user).not.toHaveProperty('ssoLinkVerified');
  });

  it('updateUser maps ssoLinkVerified to sso_link_verified without exposing it', async () => {
    mockRows([userRow]);

    const user = await usersRepository.updateUser(42, { ssoLinkVerified: true });

    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/SET sso_link_verified = \$1/),
      [true, 42],
    );
    expect(user).toEqual(baseUser);
    expect(user).not.toHaveProperty('ssoLinkVerified');
    expect(user).not.toHaveProperty('sso_link_verified');
  });
});
