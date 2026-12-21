import {
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JWTPayload,
  type RemoteJWKSet,
} from 'jose';
import { env } from '../../config/env';
import { AppError } from '../../utils/appError';

const DEFAULT_PROVIDER_TIMEOUT_MS = 5000;
const ALLOWED_ID_TOKEN_ALGORITHMS = ['RS256'];

const PROVIDER_ERROR_CODES = new Set<string>([
  'ERR_JWKS_TIMEOUT',
  'ERR_JWKS_INVALID',
  'ERR_JWK_INVALID',
  'ERR_JOSE_GENERIC',
]);

export interface OidcVerifierOptions {
  issuerUrl: string;
  clientId: string;
  jwksUri?: string;
  timeoutMs?: number;
}

export interface VerifiedSsoIdentity {
  sub: string;
  email?: string;
  preferredUsername?: string;
}

export type SsoIdTokenVerifier = (idToken: string) => Promise<VerifiedSsoIdentity>;

function invalidSsoToken(): AppError {
  return AppError.unauthorized('INVALID_SSO_TOKEN', 'Invalid or expired SSO token');
}

function providerUnavailable(cause?: unknown): AppError {
  return new AppError(503, 'SSO_PROVIDER_UNAVAILABLE', 'SSO provider is unavailable', { cause });
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function createOidcVerifier(options: OidcVerifierOptions): SsoIdTokenVerifier {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const issuerUrl = options.issuerUrl;
  const clientId = options.clientId;

  let discoveryPromise: Promise<URL> | null = null;
  let jwksPromise: Promise<RemoteJWKSet> | null = null;

  async function discoverJwksUri(): Promise<URL> {
    const issuerWithTrailingSlash = issuerUrl.endsWith('/') ? issuerUrl : `${issuerUrl}/`;
    const discoveryUrl = new URL('.well-known/openid-configuration', issuerWithTrailingSlash);
    try {
      const response = await fetch(discoveryUrl, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`OIDC discovery returned HTTP ${response.status}`);
      }
      const document: unknown = await response.json();
      const jwksUri =
        typeof document === 'object' && document !== null
          ? (document as { jwks_uri?: unknown }).jwks_uri
          : undefined;
      if (typeof jwksUri !== 'string') {
        throw new Error('OIDC discovery document is missing jwks_uri');
      }
      const parsed = new URL(jwksUri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('OIDC discovery jwks_uri must use http or https');
      }
      return parsed;
    } catch (error) {
      throw providerUnavailable(error);
    }
  }

  async function getJwks(): Promise<RemoteJWKSet> {
    if (!jwksPromise) {
      jwksPromise = (async () => {
        let jwksUri: URL;
        if (options.jwksUri) {
          jwksUri = new URL(options.jwksUri);
        } else {
          if (!discoveryPromise) {
            discoveryPromise = discoverJwksUri().catch((error: unknown) => {
              discoveryPromise = null;
              throw error;
            });
          }
          jwksUri = await discoveryPromise;
        }
        return createRemoteJWKSet(jwksUri, { timeoutDuration: timeoutMs });
      })().catch((error: unknown) => {
        jwksPromise = null;
        throw error;
      });
    }
    return jwksPromise;
  }

  return async (idToken: string): Promise<VerifiedSsoIdentity> => {
    let jwks: RemoteJWKSet;
    try {
      jwks = await getJwks();
    } catch (error) {
      throw error instanceof AppError ? error : providerUnavailable(error);
    }

    let payload: JWTPayload;
    try {
      const result = await jwtVerify(idToken, jwks, {
        algorithms: ALLOWED_ID_TOKEN_ALGORITHMS,
        issuer: issuerUrl,
        audience: clientId,
        requiredClaims: ['sub', 'exp'],
      });
      payload = result.payload;
    } catch (error) {
      if (error instanceof errors.JOSEError) {
        if (PROVIDER_ERROR_CODES.has(error.code)) {
          throw providerUnavailable(error);
        }
        throw invalidSsoToken();
      }
      throw providerUnavailable(error);
    }

    if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
      throw invalidSsoToken();
    }
    if (payload.email_verified === false || payload.email_verified === 'false') {
      throw invalidSsoToken();
    }

    return {
      sub: payload.sub,
      email: nonEmptyString(payload.email),
      preferredUsername: nonEmptyString(payload.preferred_username),
    };
  };
}

export const verifyIdToken: SsoIdTokenVerifier = createOidcVerifier({
  issuerUrl: env.OIDC_ISSUER_URL,
  clientId: env.OIDC_CLIENT_ID,
  jwksUri: env.OIDC_JWKS_URI,
});
