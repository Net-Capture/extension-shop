'use strict';

// Small dependency-free WebAuthn verifier for passkey registration and login.
// It checks the challenge, origin, relying party id, user presence and the
// signature. Attestation is requested as "none", so the attestation statement
// itself is not trusted or checked.

const crypto = require('node:crypto');

class WebAuthnError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WebAuthnError';
    this.code = 'WEBAUTHN_ERROR';
  }
}

function base64url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function fromBase64url(value) {
  if (typeof value !== 'string' || !value) return null;
  const clean = value.replace(/=+$/, '');
  if (!/^[A-Za-z0-9_-]+$/.test(clean)) return null;
  try {
    const buffer = Buffer.from(clean, 'base64url');
    return buffer.length ? buffer : null;
  } catch (error) {
    return null;
  }
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest();
}

function randomChallenge() {
  return base64url(crypto.randomBytes(32));
}

// Minimal CBOR decoder for the data WebAuthn uses (maps, arrays, bytes, text,
// unsigned and negative integers, simple values and tags).
function decodeCbor(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  let offset = 0;

  function need(count) {
    if (offset + count > buffer.length) throw new WebAuthnError('Truncated passkey data.');
  }

  function readLength(ai) {
    if (ai < 24) return ai;
    if (ai === 24) {
      need(1);
      return buffer[offset++];
    }
    if (ai === 25) {
      need(2);
      const value = buffer.readUInt16BE(offset);
      offset += 2;
      return value;
    }
    if (ai === 26) {
      need(4);
      const value = buffer.readUInt32BE(offset);
      offset += 4;
      return value;
    }
    if (ai === 27) {
      need(8);
      const value = Number(buffer.readBigUInt64BE(offset));
      offset += 8;
      return value;
    }
    throw new WebAuthnError('Unsupported passkey data.');
  }

  function readItem() {
    need(1);
    const initial = buffer[offset++];
    const major = initial >> 5;
    const ai = initial & 0x1f;
    if (major === 0) return readLength(ai);
    if (major === 1) return -1 - readLength(ai);
    if (major === 2) {
      const length = readLength(ai);
      need(length);
      const out = Buffer.from(buffer.subarray(offset, offset + length));
      offset += length;
      return out;
    }
    if (major === 3) {
      const length = readLength(ai);
      need(length);
      const out = buffer.subarray(offset, offset + length).toString('utf8');
      offset += length;
      return out;
    }
    if (major === 4) {
      const length = readLength(ai);
      if (length > 1000) throw new WebAuthnError('Unsupported passkey data.');
      const out = [];
      for (let i = 0; i < length; i++) out.push(readItem());
      return out;
    }
    if (major === 5) {
      const length = readLength(ai);
      if (length > 1000) throw new WebAuthnError('Unsupported passkey data.');
      const out = Object.create(null);
      for (let i = 0; i < length; i++) {
        const key = readItem();
        const value = readItem();
        out[typeof key === 'string' ? key : String(key)] = value;
      }
      return out;
    }
    if (major === 6) {
      readLength(ai);
      return readItem();
    }
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      if (ai === 23) return undefined;
      if (ai === 25) {
        need(2);
        offset += 2;
        return 0;
      }
      if (ai === 26) {
        need(4);
        const value = buffer.readFloatBE(offset);
        offset += 4;
        return value;
      }
      if (ai === 27) {
        need(8);
        const value = buffer.readDoubleBE(offset);
        offset += 8;
        return value;
      }
      throw new WebAuthnError('Unsupported passkey data.');
    }
    throw new WebAuthnError('Unsupported passkey data.');
  }

  return readItem();
}

function parseClientData(encoded, expectedType, expectedChallenge, expectedOrigin) {
  const raw = fromBase64url(encoded);
  if (!raw) throw new WebAuthnError('Passkey response is missing client data.');
  let data;
  try {
    data = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    throw new WebAuthnError('Passkey client data is not valid JSON.');
  }
  if (!data || typeof data !== 'object') throw new WebAuthnError('Passkey client data is not valid.');
  if (data.type !== expectedType) throw new WebAuthnError('Passkey response type is not correct.');
  if (data.challenge !== expectedChallenge) throw new WebAuthnError('Passkey challenge does not match.');
  if (data.origin !== expectedOrigin) throw new WebAuthnError('Passkey origin does not match.');
  return raw;
}

function parseAuthenticatorData(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 37) {
    throw new WebAuthnError('Passkey authenticator data is too short.');
  }
  const rpIdHash = buffer.subarray(0, 32);
  const flags = buffer[32];
  const signCount = buffer.readUInt32BE(33);
  const result = {
    rpIdHash,
    flags,
    up: (flags & 0x01) !== 0,
    uv: (flags & 0x04) !== 0,
    at: (flags & 0x40) !== 0,
    signCount,
    credentialId: null,
    coseKey: null
  };
  if (result.at) {
    if (buffer.length < 55) throw new WebAuthnError('Passkey credential data is too short.');
    const credentialIdLength = buffer.readUInt16BE(53);
    if (credentialIdLength < 16 || credentialIdLength > 1023) {
      throw new WebAuthnError('Passkey credential id is not valid.');
    }
    if (buffer.length < 55 + credentialIdLength) throw new WebAuthnError('Passkey credential data is too short.');
    result.credentialId = Buffer.from(buffer.subarray(55, 55 + credentialIdLength));
    const coseBytes = buffer.subarray(55 + credentialIdLength);
    if (!coseBytes.length) throw new WebAuthnError('Passkey public key is missing.');
    result.coseKey = decodeCbor(coseBytes);
  }
  return result;
}

function coseKeyToJwk(cose) {
  if (!cose || typeof cose !== 'object') throw new WebAuthnError('Passkey public key is missing.');
  const kty = Number(cose['1']);
  const alg = Number(cose['3']);
  if (kty === 2) {
    const crv = Number(cose['-1']);
    const x = cose['-2'];
    const y = cose['-3'];
    if (crv !== 1 || alg !== -7 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) {
      throw new WebAuthnError('Only P-256 passkeys are accepted.');
    }
    return {
      alg: 'ES256',
      algId: -7,
      jwk: { kty: 'EC', crv: 'P-256', x: base64url(x), y: base64url(y) }
    };
  }
  if (kty === 1) {
    const crv = Number(cose['-1']);
    const x = cose['-2'];
    if (crv !== 6 || alg !== -8 || !Buffer.isBuffer(x) || x.length !== 32) {
      throw new WebAuthnError('Only Ed25519 passkeys are accepted.');
    }
    return {
      alg: 'EdDSA',
      algId: -8,
      jwk: { kty: 'OKP', crv: 'Ed25519', x: base64url(x) }
    };
  }
  throw new WebAuthnError('Unsupported passkey key type.');
}

function rpIdMatches(actualHash, expectedRpId) {
  if (!Buffer.isBuffer(actualHash) || actualHash.length !== 32) return false;
  const expected = sha256(String(expectedRpId || ''));
  return crypto.timingSafeEqual(actualHash, expected);
}

function verifyRegistration({ response, expectedChallenge, expectedOrigin, expectedRpId }) {
  if (!response || typeof response !== 'object') throw new WebAuthnError('Passkey response is missing.');
  parseClientData(response.clientDataJSON, 'webauthn.create', expectedChallenge, expectedOrigin);
  const attRaw = fromBase64url(response.attestationObject);
  if (!attRaw) throw new WebAuthnError('Passkey attestation is missing.');
  const att = decodeCbor(attRaw);
  if (!att || typeof att !== 'object' || typeof att.fmt !== 'string' || !Buffer.isBuffer(att.authData)) {
    throw new WebAuthnError('Passkey attestation is not valid.');
  }
  const parsed = parseAuthenticatorData(att.authData);
  if (!parsed.up) throw new WebAuthnError('Passkey user presence is missing.');
  if (!parsed.at) throw new WebAuthnError('Passkey credential data is missing.');
  if (!rpIdMatches(parsed.rpIdHash, expectedRpId)) throw new WebAuthnError('Passkey relying party does not match.');
  if (!parsed.credentialId || parsed.credentialId.length < 16) throw new WebAuthnError('Passkey credential id is not valid.');
  const key = coseKeyToJwk(parsed.coseKey);
  return {
    credentialId: base64url(parsed.credentialId),
    publicKeyJwk: key.jwk,
    alg: key.alg,
    algId: key.algId,
    signCount: parsed.signCount
  };
}

function verifyAssertion({ response, credential, expectedChallenge, expectedOrigin, expectedRpId }) {
  if (!response || typeof response !== 'object') throw new WebAuthnError('Passkey response is missing.');
  if (!credential || !credential.publicKeyJwk || !credential.alg) throw new WebAuthnError('Passkey is not known.');
  const clientDataJSON = parseClientData(response.clientDataJSON, 'webauthn.get', expectedChallenge, expectedOrigin);
  const authRaw = fromBase64url(response.authenticatorData);
  if (!authRaw) throw new WebAuthnError('Passkey authenticator data is missing.');
  const signature = fromBase64url(response.signature);
  if (!signature) throw new WebAuthnError('Passkey signature is missing.');
  const parsed = parseAuthenticatorData(authRaw);
  if (!parsed.up) throw new WebAuthnError('Passkey user presence is missing.');
  if (!rpIdMatches(parsed.rpIdHash, expectedRpId)) throw new WebAuthnError('Passkey relying party does not match.');
  const storedCount = Number.isFinite(credential.counter) ? credential.counter : 0;
  if ((parsed.signCount !== 0 || storedCount !== 0) && parsed.signCount <= storedCount) {
    throw new WebAuthnError('Passkey counter did not increase.');
  }
  const signed = Buffer.concat([authRaw, sha256(clientDataJSON)]);
  let key;
  try {
    key = crypto.createPublicKey({ key: credential.publicKeyJwk, format: 'jwk' });
  } catch (error) {
    throw new WebAuthnError('Stored passkey key is not valid.');
  }
  let ok = false;
  try {
    if (credential.alg === 'ES256') {
      ok = crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, signature);
    } else if (credential.alg === 'EdDSA') {
      ok = crypto.verify(null, signed, key, signature);
    }
  } catch (error) {
    ok = false;
  }
  if (!ok) throw new WebAuthnError('Passkey signature is not valid.');
  return { signCount: parsed.signCount };
}

module.exports = {
  WebAuthnError,
  base64url,
  fromBase64url,
  randomChallenge,
  decodeCbor,
  verifyRegistration,
  verifyAssertion
};
