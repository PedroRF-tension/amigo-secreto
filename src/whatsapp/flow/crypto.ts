import { constants, createCipheriv, createDecipheriv, privateDecrypt } from "node:crypto";

const CIPHER = "aes-128-gcm";
const TAG_BYTES = 16;

/** The endpoint answers this with HTTP 421, which makes WhatsApp refetch the public key and retry once. */
export class FlowDecryptError extends Error {
  constructor() {
    super("Flow request could not be decrypted");
    this.name = "FlowDecryptError";
  }
}

export interface DecryptedFlowRequest {
  body: unknown;
  /** Both are needed to encrypt the response to this request. */
  aesKey: Buffer;
  iv: Buffer;
}

/**
 * RSA-OAEP with SHA-256 and MGF1-SHA-256 unwraps a 128-bit AES key, which opens an AES-GCM body with
 * its 16-byte tag at the end. Anything unreadable, including a body that isn't JSON, is a FlowDecryptError.
 */
export function decryptFlowRequest(encrypted: unknown, privateKeyPem: string): DecryptedFlowRequest {
  try {
    const { encrypted_aes_key, encrypted_flow_data, initial_vector } = encrypted as Record<string, string>;
    // oaepHash also sets the MGF1 hash, because OpenSSL defaults MGF1 to the OAEP digest.
    const aesKey = privateDecrypt(
      { key: privateKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(encrypted_aes_key, "base64"),
    );
    const iv = Buffer.from(initial_vector, "base64");
    const sealed = Buffer.from(encrypted_flow_data, "base64");

    // authTagLength refuses a truncated tag, which GCM would otherwise check only as far as it goes.
    const decipher = createDecipheriv(CIPHER, aesKey, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    const clear = Buffer.concat([decipher.update(sealed.subarray(0, -TAG_BYTES)), decipher.final()]);

    return { body: JSON.parse(clear.toString("utf-8")), aesKey, iv };
  } catch {
    throw new FlowDecryptError();
  }
}

/** The same key and the request's IV with every bit flipped, returned as plain-text Base64. */
export function encryptFlowResponse(response: unknown, aesKey: Buffer, iv: Buffer): string {
  const flippedIv = Buffer.from(iv.map((byte) => byte ^ 0xff));
  const cipher = createCipheriv(CIPHER, aesKey, flippedIv, { authTagLength: TAG_BYTES });
  return Buffer.concat([
    cipher.update(JSON.stringify(response), "utf-8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}
