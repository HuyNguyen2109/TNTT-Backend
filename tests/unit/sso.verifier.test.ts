import { createServer, type Server } from 'node:http';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createOidcProviderClient, createOidcVerifier } from '../../src/modules/auth/sso.verifier';

const CLIENT_ID = 'tntt-web-app';

interface SignIdTokenOptions {
  claims?: Record<string, unknown>;
  issuer?: string;
  audience?: string | string[];
  expiresAt?: string;
  notBefore?: string;
  subject?: string | null;
  key?: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
  alg?: 'RS256' | 'HS256';
  kid?: string;
}

let server: Server;
let baseUrl = '';
let issuerUrl = '';
let otherIssuerUrl = '';
let signingKey: Awaited<ReturnType<typeof generateKeyPair>>;
let otherKey: Awaited<ReturnType<typeof generateKeyPair>>;
let publicJwk: JWK;
let counts: { discovery: number; jwks: number };

function listen(httpServer: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => {
      const address = httpServer.address();
      if (address !== null && typeof address === 'object') {
        resolve(address.port);
      } else {
        reject(new Error('Test server did not expose a TCP port'));
      }
    });
  });
}

function close(httpServer: Server): Promise<void> {
  httpServer.closeAllConnections();
  return new Promise((resolve, reject) => {
    httpServer.close((error) => (error ? reject(error) : resolve()));
  });
}

async function signIdToken(options: SignIdTokenOptions = {}): Promise<string> {
  const payload: Record<string, unknown> = {
    email: 'alice@example.com',
    preferred_username: 'alice',
    ...options.claims,
  };
  const alg = options.alg ?? 'RS256';
  let jwt = new SignJWT(payload)
    .setProtectedHeader({ alg, kid: options.kid ?? 'test-key' })
    .setIssuer(options.issuer ?? issuerUrl)
    .setAudience(options.audience ?? CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime(options.expiresAt ?? '5m');

  if (options.notBefore !== undefined) {
    jwt = jwt.setNotBefore(options.notBefore);
  }
  if (options.subject === null) {
    // Deliberately omit the sub claim.
  } else if (options.subject !== undefined) {
    jwt = jwt.setSubject(options.subject);
  } else {
    jwt = jwt.setSubject('subject-123');
  }

  if (alg === 'HS256') {
    return jwt.sign(new TextEncoder().encode('shared-hmac-secret-at-least-32-characters-long'));
  }
  return jwt.sign(options.key ?? signingKey.privateKey);
}

beforeAll(async () => {
  signingKey = await generateKeyPair('RS256');
  otherKey = await generateKeyPair('RS256');
  publicJwk = {
    ...(await exportJWK(signingKey.publicKey)),
    kid: 'test-key',
    alg: 'RS256',
    use: 'sig',
  };

  server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1').pathname;

    if (pathname === '/slow-issuer/.well-known/openid-configuration') {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jwks_uri: `${baseUrl}/jwks` }));
      }, 250);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (pathname === '/broken-issuer/.well-known/openid-configuration') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (pathname === '/mismatch-issuer/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ issuer: `${baseUrl}/another-issuer`, jwks_uri: `${baseUrl}/jwks` }));
      return;
    }
    if (pathname.endsWith('/.well-known/openid-configuration')) {
      counts.discovery += 1;
      const issuer = `${baseUrl}${pathname.slice(0, -'/.well-known/openid-configuration'.length)}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          issuer,
          jwks_uri: `${baseUrl}/jwks`,
          userinfo_endpoint: `${baseUrl}/userinfo`,
        }),
      );
      return;
    }
    if (pathname === '/jwks') {
      counts.jwks += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    if (pathname === '/userinfo') {
      const authorization = req.headers.authorization ?? '';
      const token = authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';
      if (token === 'denied-access') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_token' }));
        return;
      }
      if (token === 'broken-access') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unavailable' }));
        return;
      }
      if (token === 'good-access') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sub: 'subject-123',
            email: 'info@example.com',
            email_verified: true,
          }),
        );
        return;
      }
      if (token === 'unverified-access') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sub: 'subject-123',
            email: 'info@example.com',
            email_verified: false,
          }),
        );
        return;
      }
      if (token === 'other-subject-access') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sub: 'other-subject',
            email: 'info@example.com',
            email_verified: true,
          }),
        );
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_token' }));
      return;
    }
    if (pathname === '/jwks-500') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'provider down' }));
      return;
    }
    if (pathname === '/jwks-duplicate') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk, publicJwk] }));
      return;
    }
    if (pathname === '/jwks-slow') {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [publicJwk] }));
      }, 250);
      res.on('close', () => clearTimeout(timer));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  const port = await listen(server);
  baseUrl = `http://127.0.0.1:${port}`;
  issuerUrl = `${baseUrl}/issuer`;
  otherIssuerUrl = `${baseUrl}/other-issuer`;
});

afterAll(async () => {
  await close(server);
});

beforeEach(() => {
  counts = { discovery: 0, jwks: 0 };
});

describe('createOidcVerifier', () => {
  it('verifies a signed ID token through discovery and caches discovery and JWKS', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });
    const token = await signIdToken({ claims: { email_verified: true } });

    const identity = await verify(token);

    expect(identity).toEqual({
      sub: 'subject-123',
      email: 'alice@example.com',
    });
    expect(identity).not.toHaveProperty('preferredUsername');
    expect(counts.discovery).toBe(1);
    expect(counts.jwks).toBe(1);

    await expect(verify(token)).resolves.toEqual(identity);
    expect(counts.discovery).toBe(1);
    expect(counts.jwks).toBe(1);
  });

  it('fetches userinfo with the access token and requires a matching sub and verified email', async () => {
    const client = createOidcProviderClient({
      issuerUrl,
      clientId: CLIENT_ID,
      timeoutMs: 500,
    });

    await expect(client.fetchUserInfo('good-access', 'subject-123')).resolves.toEqual({
      sub: 'subject-123',
      email: 'info@example.com',
    });
    await expect(client.fetchUserInfo('unverified-access', 'subject-123')).resolves.toEqual({
      sub: 'subject-123',
    });
    await expect(client.fetchUserInfo('other-subject-access', 'subject-123')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
    await expect(client.fetchUserInfo('denied-access', 'subject-123')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
    await expect(client.fetchUserInfo('broken-access', 'subject-123')).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
    await expect(client.fetchUserInfo('   ', 'subject-123')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
  });

  it('uses the discovered issuer for iss validation when the configured issuer has a trailing slash', async () => {
    const verify = createOidcVerifier({
      issuerUrl: `${issuerUrl}/`,
      clientId: CLIENT_ID,
      timeoutMs: 500,
    });
    const token = await signIdToken({ issuer: issuerUrl });

    await expect(verify(token)).resolves.toMatchObject({ sub: 'subject-123' });
  });

  it('returns SSO_PROVIDER_UNAVAILABLE when discovery issuer does not match configuration', async () => {
    const verify = createOidcVerifier({
      issuerUrl: `${baseUrl}/mismatch-issuer`,
      clientId: CLIENT_ID,
      timeoutMs: 500,
    });

    await expect(
      verify(await signIdToken({ issuer: `${baseUrl}/mismatch-issuer` })),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
  });

  it('accepts an audience array containing the configured client id', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });
    const token = await signIdToken({ audience: ['another-client', CLIENT_ID] });

    await expect(verify(token)).resolves.toMatchObject({ sub: 'subject-123' });
  });

  it('uses OIDC_JWKS_URI directly when configured and skips discovery', async () => {
    const verify = createOidcVerifier({
      issuerUrl,
      clientId: CLIENT_ID,
      jwksUri: `${baseUrl}/jwks`,
      timeoutMs: 500,
    });

    await expect(verify(await signIdToken())).resolves.toMatchObject({ sub: 'subject-123' });
    expect(counts.discovery).toBe(0);
    expect(counts.jwks).toBe(1);
  });

  it('exposes email only when email_verified is strict boolean true', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });

    const verified = await verify(await signIdToken({ claims: { email_verified: true } }));
    expect(verified).toEqual({ sub: 'subject-123', email: 'alice@example.com' });

    const missing = await verify(await signIdToken());
    expect(missing).toEqual({ sub: 'subject-123' });

    for (const value of [false, 'true', 'false', 0, 1, null]) {
      const identity = await verify(await signIdToken({ claims: { email_verified: value } }));
      expect(identity).toEqual({ sub: 'subject-123' });
      expect(identity.email).toBeUndefined();
      expect(identity).not.toHaveProperty('preferredUsername');
    }

    const emptyEmail = await verify(
      await signIdToken({ claims: { email: '  ', email_verified: true } }),
    );
    expect(emptyEmail).toEqual({ sub: 'subject-123' });
  });

  it.each<[string, SignIdTokenOptions]>([
    ['wrong issuer', { issuer: otherIssuerUrl }],
    ['wrong audience', { audience: 'other-client' }],
    ['expired token', { expiresAt: '-2m' }],
    ['nbf beyond clock tolerance', { notBefore: '2m' }],
    ['missing sub', { subject: null }],
    ['empty sub', { subject: '   ' }],
  ])('rejects a token with %s as INVALID_SSO_TOKEN', async (_label, options) => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });
    const token = await signIdToken(options);

    await expect(verify(token)).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
  });

  it('accepts a token with nbf within the 30 second clock tolerance', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });
    const token = await signIdToken({ notBefore: '10s' });

    await expect(verify(token)).resolves.toMatchObject({ sub: 'subject-123' });
  });

  it('rejects a token with a bad signature as INVALID_SSO_TOKEN', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });
    const token = await signIdToken({ key: otherKey.privateKey });

    await expect(verify(token)).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
  });

  it('rejects HS256 and unsigned tokens as INVALID_SSO_TOKEN', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });
    const hmacToken = await signIdToken({ alg: 'HS256', kid: undefined });
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: issuerUrl,
        aud: CLIENT_ID,
        sub: 'subject-123',
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    ).toString('base64url');
    const unsignedToken = `${header}.${payload}.`;

    await expect(verify(hmacToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
    await expect(verify(unsignedToken)).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
  });

  it('rejects malformed tokens as INVALID_SSO_TOKEN', async () => {
    const verify = createOidcVerifier({ issuerUrl, clientId: CLIENT_ID, timeoutMs: 500 });

    await expect(verify('not-a-jwt')).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_SSO_TOKEN',
    });
  });

  it('returns SSO_PROVIDER_UNAVAILABLE when discovery fails', async () => {
    const verify = createOidcVerifier({
      issuerUrl: `${baseUrl}/broken-issuer`,
      clientId: CLIENT_ID,
      timeoutMs: 500,
    });

    await expect(verify(await signIdToken({ issuer: `${baseUrl}/broken-issuer` }))).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
  });

  it('returns SSO_PROVIDER_UNAVAILABLE when discovery times out', async () => {
    const verify = createOidcVerifier({
      issuerUrl: `${baseUrl}/slow-issuer`,
      clientId: CLIENT_ID,
      timeoutMs: 30,
    });

    await expect(verify(await signIdToken({ issuer: `${baseUrl}/slow-issuer` }))).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
  });

  it('returns SSO_PROVIDER_UNAVAILABLE when the JWKS endpoint fails', async () => {
    const verify = createOidcVerifier({
      issuerUrl,
      clientId: CLIENT_ID,
      jwksUri: `${baseUrl}/jwks-500`,
      timeoutMs: 500,
    });

    await expect(verify(await signIdToken())).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
  });

  it('returns SSO_PROVIDER_UNAVAILABLE when the JWKS request times out', async () => {
    const verify = createOidcVerifier({
      issuerUrl,
      clientId: CLIENT_ID,
      jwksUri: `${baseUrl}/jwks-slow`,
      timeoutMs: 30,
    });

    await expect(verify(await signIdToken())).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
  });

  it('returns SSO_PROVIDER_UNAVAILABLE when multiple JWKS keys match', async () => {
    const verify = createOidcVerifier({
      issuerUrl,
      clientId: CLIENT_ID,
      jwksUri: `${baseUrl}/jwks-duplicate`,
      timeoutMs: 500,
    });

    await expect(verify(await signIdToken())).rejects.toMatchObject({
      statusCode: 503,
      code: 'SSO_PROVIDER_UNAVAILABLE',
    });
  });
});
