import { constants, createCipheriv, createDecipheriv, createHmac, publicEncrypt, randomBytes } from "node:crypto";

/** What WhatsApp's client does on its side of the Flow endpoint's crypto. */
export interface SealedRequest {
  body: { encrypted_flow_data: string; encrypted_aes_key: string; initial_vector: string };
  aesKey: Buffer;
  iv: Buffer;
}

export function sealRequest(payload: unknown, publicKeyPem: string): SealedRequest {
  const aesKey = randomBytes(16);
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-128-gcm", aesKey, iv);
  const flowData = Buffer.concat([cipher.update(JSON.stringify(payload), "utf-8"), cipher.final(), cipher.getAuthTag()]);
  const wrappedKey = publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    aesKey,
  );
  return {
    body: {
      encrypted_flow_data: flowData.toString("base64"),
      encrypted_aes_key: wrappedKey.toString("base64"),
      initial_vector: iv.toString("base64"),
    },
    aesKey,
    iv,
  };
}

/** Opens the endpoint's plain-text Base64 answer, using the request's key and its flipped IV. */
export function openResponse(base64: string, aesKey: Buffer, iv: Buffer): unknown {
  const sealed = Buffer.from(base64, "base64");
  const flipped = Buffer.from(iv.map((byte) => byte ^ 0xff));
  const decipher = createDecipheriv("aes-128-gcm", aesKey, flipped, { authTagLength: 16 });
  decipher.setAuthTag(sealed.subarray(-16));
  const clear = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  return JSON.parse(clear.toString("utf-8"));
}

export function sign(rawBody: string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}
