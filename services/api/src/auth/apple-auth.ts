import { UnauthorizedException } from '@nestjs/common';
import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'crypto';

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = `${APPLE_ISSUER}/auth/keys`;
const KEYS_TTL_MS = 6 * 60 * 60 * 1000;
const KEYS_REFRESH_COOLDOWN_MS = 60 * 1000;

type AppleJwk = JsonWebKey & { kid?: string };

let cachedKeys = new Map<string, KeyObject>();
let fetchedAt = 0;

async function loadAppleKeys() {
  const response = await fetch(APPLE_KEYS_URL, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Apple keys request failed: ${response.status}`);
  const body = (await response.json()) as { keys?: AppleJwk[] };
  const next = new Map<string, KeyObject>();
  for (const jwk of body.keys ?? []) {
    if (jwk.kid && jwk.kty === 'RSA') {
      next.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    }
  }
  cachedKeys = next;
  fetchedAt = Date.now();
}

async function getAppleKey(kid: string) {
  const age = Date.now() - fetchedAt;
  if (age > KEYS_TTL_MS || (!cachedKeys.has(kid) && age > KEYS_REFRESH_COOLDOWN_MS)) {
    await loadAppleKeys();
  }
  return cachedKeys.get(kid);
}

function decodePart<T>(part: string): T {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T;
}

export type AppleIdentity = { appleId: string; email: string | null };

export async function verifyAppleIdentityToken(token: string): Promise<AppleIdentity> {
  const audience = process.env.APPLE_BUNDLE_ID?.trim() || 'com.moonsjob.app';
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Malformed token');
    const [rawHeader, rawPayload, rawSignature] = parts;

    const header = decodePart<{ alg?: string; kid?: string }>(rawHeader);
    if (header.alg !== 'RS256' || !header.kid) throw new Error('Unsupported token');

    const key = await getAppleKey(header.kid);
    if (!key) throw new Error('Unknown key');

    const valid = verify(
      'RSA-SHA256',
      Buffer.from(`${rawHeader}.${rawPayload}`),
      key,
      Buffer.from(rawSignature, 'base64url'),
    );
    if (!valid) throw new Error('Bad signature');

    const payload = decodePart<{
      iss?: string;
      aud?: string;
      exp?: number;
      sub?: string;
      email?: string;
      email_verified?: boolean | string;
    }>(rawPayload);

    if (payload.iss !== APPLE_ISSUER || payload.aud !== audience || !payload.sub) {
      throw new Error('Invalid claims');
    }
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
      throw new Error('Expired token');
    }

    const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
    return {
      appleId: payload.sub,
      email: payload.email && emailVerified ? payload.email : null,
    };
  } catch {
    throw new UnauthorizedException('Invalid Apple token');
  }
}
