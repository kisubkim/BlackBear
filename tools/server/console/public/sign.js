// Copyright (c) 2026 Kisub Kim. All Rights Reserved.
// SPDX-License-Identifier: LicenseRef-Blackbear-Proprietary

// Signs a policy in the browser the way `blackbear policy sign` does
// (flattened JWS, EdDSA/Ed25519). The private key file is read here and never
// sent to the server.

const encoder = new TextEncoder();

function b64url(bytes) {
  let text = '';
  for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const b64urlText = (text) => b64url(encoder.encode(text));

/** Imports a PKCS#8 PEM Ed25519 private key; returns the key and its public key (base64url). */
export async function importPrivateKey(pem) {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(body) || body.length < 40) {
    throw new Error('개인 키 파일 형식이 아닙니다(blackbear policy keygen 이 만든 .private.pem)');
  }
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  let key;
  try {
    key = await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, true, ['sign']);
  } catch (error) {
    if (!crypto.subtle)
      throw new Error('이 브라우저는 https가 아니어서 서명 기능을 쓸 수 없습니다', {
        cause: error,
      });
    throw new Error(
      `이 브라우저가 Ed25519 키를 읽지 못했습니다(${error.name}). 최신 Chrome·Edge·Firefox를 쓰거나, 관리 PC에서 prepare-policy 로 서명하세요.`,
      { cause: error },
    );
  }
  const jwk = await crypto.subtle.exportKey('jwk', key);
  return { key, publicKey: jwk.x };
}

/** The key id whose public key matches, or null. */
export function matchKey(signing, publicKey) {
  return (signing?.keys ?? []).find((k) => k.publicKey === publicKey)?.kid ?? null;
}

/** A signed policy: { protected, payload, signature }. `expires` is YYYY-MM-DD (end of day, UTC). */
export async function signPolicy(policy, { key, kid, version, expires, now = new Date() }) {
  const header = b64urlText(JSON.stringify({ alg: 'EdDSA', kid }));
  const payload = b64urlText(
    JSON.stringify({
      policyVersion: version,
      issuedAt: now.toISOString(),
      expiresAt: new Date(`${expires}T23:59:59Z`).toISOString(),
      policy,
    }),
  );
  const signature = await crypto.subtle.sign(
    { name: 'Ed25519' },
    key,
    encoder.encode(`${header}.${payload}`),
  );
  return { protected: header, payload, signature: b64url(signature) };
}
