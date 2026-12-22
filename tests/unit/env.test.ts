import { describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../../src/config/env';

const minimalEnv: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://tntt:tntt_password@localhost:5432/tntt_test',
  REDIS_URL: 'redis://localhost:6379/15',
  JWT_SECRET: 'x'.repeat(32),
  OIDC_ISSUER_URL: 'https://idp.example.test/realms/tntt',
  OIDC_CLIENT_ID: 'tntt-web-app',
};

describe('parseEnv', () => {
  it('applies safe defaults for optional settings', () => {
    const parsed = parseEnv(minimalEnv);

    expect(parsed.PORT).toBe(3000);
    expect(parsed.APP_NAME).toBe('tntt');
    expect(parsed.LOG_LEVEL).toBe('info');
    expect(parsed.JWT_TTL_SECONDS).toBe(3600);
    expect(parsed.OIDC_JWKS_URI).toBeUndefined();
    expect(parsed.USER_CACHE_TTL_SECONDS).toBe(300);
    expect(parsed.RATE_LIMIT_WINDOW_SECONDS).toBe(60);
    expect(parsed.RATE_LIMIT_MAX).toBe(100);
    expect(parsed.SHUTDOWN_TIMEOUT_MS).toBe(10000);
  });

  it('coerces numeric environment values', () => {
    const parsed = parseEnv({
      ...minimalEnv,
      PORT: '8080',
      DATABASE_POOL_MAX: '5',
      RATE_LIMIT_MAX: '42',
    });

    expect(parsed.PORT).toBe(8080);
    expect(parsed.DATABASE_POOL_MAX).toBe(5);
    expect(parsed.RATE_LIMIT_MAX).toBe(42);
  });

  it('crashes with a clear message when a required variable is missing', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { DATABASE_URL: _missing, ...withoutDatabase } = minimalEnv;

    expect(() => parseEnv(withoutDatabase)).toThrow(/Invalid environment configuration.*DATABASE_URL/);
    expect(stderrSpy).toHaveBeenCalledWith(expect.stringContaining('DATABASE_URL'));

    stderrSpy.mockRestore();
  });

  it('rejects a weak JWT secret', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    expect(() => parseEnv({ ...minimalEnv, JWT_SECRET: 'too-short' })).toThrow(/JWT_SECRET/);

    stderrSpy.mockRestore();
  });

  it('requires OIDC issuer and client id', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { OIDC_ISSUER_URL: _issuer, ...withoutIssuer } = minimalEnv;
    const { OIDC_CLIENT_ID: _clientId, ...withoutClientId } = minimalEnv;

    expect(() => parseEnv(withoutIssuer)).toThrow(/OIDC_ISSUER_URL/);
    expect(() => parseEnv(withoutClientId)).toThrow(/OIDC_CLIENT_ID/);
    expect(() => parseEnv({ ...minimalEnv, OIDC_CLIENT_ID: '   ' })).toThrow(/OIDC_CLIENT_ID/);
    expect(() => parseEnv({ ...minimalEnv, OIDC_ISSUER_URL: 'not-a-url' })).toThrow(
      /OIDC_ISSUER_URL/,
    );

    stderrSpy.mockRestore();
  });

  it('accepts an optional OIDC JWKS URI and rejects an invalid one', () => {
    const parsed = parseEnv({
      ...minimalEnv,
      OIDC_JWKS_URI: 'https://idp.example.test/realms/tntt/certs',
    });
    expect(parsed.OIDC_JWKS_URI).toBe('https://idp.example.test/realms/tntt/certs');

    const withBlank = parseEnv({ ...minimalEnv, OIDC_JWKS_URI: '   ' });
    expect(withBlank.OIDC_JWKS_URI).toBeUndefined();

    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect(() => parseEnv({ ...minimalEnv, OIDC_JWKS_URI: 'not-a-url' })).toThrow(
      /OIDC_JWKS_URI/,
    );
    stderrSpy.mockRestore();
  });

  it('restricts OIDC URLs to http and https', () => {
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    expect(() =>
      parseEnv({ ...minimalEnv, OIDC_ISSUER_URL: 'ftp://idp.example.test/realms/tntt' }),
    ).toThrow(/OIDC_ISSUER_URL/);
    expect(() =>
      parseEnv({ ...minimalEnv, OIDC_JWKS_URI: 'ftp://idp.example.test/realms/tntt/certs' }),
    ).toThrow(/OIDC_JWKS_URI/);
    expect(() =>
      parseEnv({ ...minimalEnv, OIDC_ISSUER_URL: 'file:///etc/passwd' }),
    ).toThrow(/OIDC_ISSUER_URL/);

    const parsed = parseEnv({
      ...minimalEnv,
      OIDC_ISSUER_URL: 'http://127.0.0.1:4010/application/o/tntt/',
      OIDC_JWKS_URI: 'http://127.0.0.1:4010/application/o/tntt/jwks/',
    });
    expect(parsed.OIDC_ISSUER_URL).toBe('http://127.0.0.1:4010/application/o/tntt/');
    expect(parsed.OIDC_JWKS_URI).toBe('http://127.0.0.1:4010/application/o/tntt/jwks/');

    stderrSpy.mockRestore();
  });
});
