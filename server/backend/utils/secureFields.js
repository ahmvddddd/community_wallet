//utils/secureFields.js
const { encrypt, decrypt } = require('./cryptoHelper');

function extractCipherText(val) {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed.startsWith('v1:')) {
      return trimmed;
    }
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed.encrypted === 'string') {
          return parsed.encrypted;
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  if (val && typeof val === 'object' && typeof val.encrypted === 'string') {
    return val.encrypted;
  }

  return null;
}

function encryptFields(obj, fields) {
  if (!obj) return obj;
  const clone = { ...obj };

  for (const key of fields) {
    const val = clone[key];
    if (val === undefined || val === null) continue;

    const raw = typeof val === 'object' ? JSON.stringify(val) : String(val);
    clone[key] = encrypt(raw);
  }
  return clone;
}

function decryptFields(row, fields) {
  if (!row) return row;
  const clone = { ...row };

  for (const key of fields) {
    const val = clone[key];
    if (val === undefined || val === null) continue;

    const cipherText = extractCipherText(val);
    if (!cipherText) continue;

    try {
      const plain = decrypt(cipherText);

      try {
        clone[key] = JSON.parse(plain);
      } catch {
        clone[key] = plain;
      }
    } catch (err) {
      console.error(`Failed to decrypt field "${key}":`, err.message);
      clone[key] = val;
    }
  }
  return clone;
}

module.exports = { encryptFields, decryptFields };