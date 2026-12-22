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
  'ERR_JWKS_MULTIPLE_MATCHING_KEYS',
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

interface OidcProviderMetadata {
  issuer: string;
  jwksUri: URL;
}

interface ResolvedJwks {
  jwks: RemoteJWKSet;
  issuer: string;
}

export function createOidcVerifier(options: OidcVerifierOptions): SsoIdTokenVerifier {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS;
  const issuerUrl = options.issuerUrl;
  const clientId = options.clientId;

  let discoveryPromise: Promise<OidcProviderMetadata> | null = null;
  let jwksPromise: Promise<ResolvedJwks> | null = null;

  async function discoverProviderMetadata(): Promise<OidcProviderMetadata> {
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
      if (typeof document !== 'object' || document === null) {
        throw new Error('OIDC discovery document is not a JSON object');
      }
      const raw = document as { issuer?: unknown; jwks_uri?: unknown };
      const discoveredIssuer = nonEmptyString(raw.issuer);
      if (!discoveredIssuer) {
        throw new Error('OIDC discovery document is missing issuer');
      }
      const parsedIssuer = new URL(discoveredIssuer);
      if (parsedIssuer.protocol !== 'https:' && parsedIssuer.protocol !== 'http:') {
        throw new Error('OIDC discovery issuer must use http or https');
      }
      const normalizeIssuer = (value: string): string => value.replace(/\/+$/, '');
      if (normalizeIssuer(discoveredIssuer) !== normalizeIssuer(issuerUrl)) {
        throw new Error('OIDC discovery issuer does not match OIDC_ISSUER_URL');
      }

      const jwksUri = nonEmptyString(raw.jwks_uri);
      if (!jwksUri) {
        throw new Error('OIDC discovery document is missing jwks_uri');
      }
      const parsed = new URL(jwksUri);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('OIDC discovery jwks_uri must use http or https');
      }
      return { issuer: discoveredIssuer, jwksUri: parsed };
    } catch (error) {
      throw providerUnavailable(error);
    }
  }

  async function getJwks(): Promise<ResolvedJwks> {
    if (!jwksPromise) {
      jwksPromise = (async () => {
        let jwksUri: URL;
        let expectedIssuer: string;
        if (options.jwksUri) {
          jwksUri = new URL(options.jwksUri);
          expectedIssuer = issuerUrl;
        } else {
          if (!discoveryPromise) {
            discoveryPromise = discoverProviderMetadata().catch((error: unknown) => {
              discoveryPromise = null;
              throw error;
            });
          }
          const metadata = await discoveryPromise;
          jwksUri = metadata.jwksUri;
          // Use the exact issuer from discovery for `iss` validation. Some
          // providers (e.g. Zitadel) publish a slash-less issuer while the
          // configured discovery base may include a trailing slash.
          expectedIssuer = metadata.issuer;
        }
        return {
          jwks: createRemoteJWKSet(jwksUri, { timeoutDuration: timeoutMs }),
          issuer: expectedIssuer,
        };
      })().catch((error: unknown) => {
        jwksPromise = null;
        throw error;
      });
    }
    return jwksPromise;
  }

  return async (idToken: string): Promise<VerifiedSsoIdentity> => {
    let resolved: ResolvedJwks;
    try {
      resolved = await getJwks();
    } catch (error) {
      throw error instanceof AppError ? error : providerUnavailable(error);
    }

    let payload: JWTPayload;
    try {
      const result = await jwtVerify(idToken, resolved.jwks, {
        algorithms: ALLOWED_ID_TOKEN_ALGORITHMS,
        issuer: resolved.issuer,
        audience: clientId,
        requiredClaims: ['sub', 'exp'],
        clockTolerance: 30,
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

    const verifiedEmail =
      payload.email_verified === true ? nonEmptyString(payload.email) : undefined;
    return {
      sub: payload.sub,
      ...(verifiedEmail !== undefined ? { email: verifiedEmail } : {}),
    };
  };
}

export const verifyIdToken: SsoIdTokenVerifier = createOidcVerifier({
  issuerUrl: env.OIDC_ISSUER_URL,
  clientId: env.OIDC_CLIENT_ID,
  jwksUri: env.OIDC_JWKS_URI,
});
