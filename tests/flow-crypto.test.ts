import { constants, generateKeyPairSync, publicEncrypt, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
// A verbatim copy of Meta's sample, so a misreading shared by our endpoint and our simulator can't pass.
// WhatsApp/WhatsApp-Flows-Tools@2884a99, examples/endpoint/nodejs/basic/src/encryption.js
import { decryptRequest as metaDecrypt, encryptResponse as metaEncrypt } from "../dev/simulator/flow/meta-sample/encryption.js";
import { openResponse, sealRequest } from "../dev/simulator/flow/client";
import { decryptFlowRequest, encryptFlowResponse, FlowDecryptError } from "../src/whatsapp/flow/crypto";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const other = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const REQUEST = { version: "3.0", action: "data_exchange", screen: "NAME", data: { name: "João Ação" }, flow_token: "t" };

describe("Flow crypto against Meta's sample", () => {
  it("decrypts what Meta's sample decrypts, to the same payload, key and IV", () => {
    const sealed = sealRequest(REQUEST, publicKey);
    const theirs = metaDecrypt(sealed.body, privateKey, "");
    const ours = decryptFlowRequest(sealed.body, privateKey);

    expect(theirs.decryptedBody).toEqual(REQUEST);
    expect(ours.body).toEqual(theirs.decryptedBody);
    expect(ours.aesKey.equals(theirs.aesKeyBuffer)).toBe(true);
    expect(ours.iv.equals(theirs.initialVectorBuffer)).toBe(true);
  });

  it("encrypts a response byte for byte as Meta's sample does", () => {
    const sealed = sealRequest(REQUEST, publicKey);
    const response = { screen: "VARIATIONS", data: { name: "João Ação" } };

    const ours = encryptFlowResponse(response, sealed.aesKey, sealed.iv);
    expect(ours).toBe(metaEncrypt(response, sealed.aesKey, sealed.iv));
    expect(openResponse(ours, sealed.aesKey, sealed.iv)).toEqual(response);
  });
});

describe("decryptFlowRequest", () => {
  const failsToDecrypt = (body: unknown) =>
    expect(() => decryptFlowRequest(body, privateKey)).toThrow(FlowDecryptError);

  it("fails on another key pair", () => {
    failsToDecrypt(sealRequest(REQUEST, other.publicKey).body);
  });

  it("fails on a changed body", () => {
    const { body } = sealRequest(REQUEST, publicKey);
    const bytes = Buffer.from(body.encrypted_flow_data, "base64");
    bytes[0] ^= 0xff;
    failsToDecrypt({ ...body, encrypted_flow_data: bytes.toString("base64") });
  });

  it("refuses a tag shorter than 16 bytes, which GCM would otherwise accept", () => {
    const { body } = sealRequest(REQUEST, publicKey);
    const bytes = Buffer.from(body.encrypted_flow_data, "base64");
    failsToDecrypt({ ...body, encrypted_flow_data: bytes.subarray(0, 12).toString("base64") });
  });

  it("refuses an AES key that isn't 128 bits", () => {
    const { body } = sealRequest(REQUEST, publicKey);
    const longKey = publicEncrypt(
      { key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      randomBytes(32),
    );
    failsToDecrypt({ ...body, encrypted_aes_key: longKey.toString("base64") });
  });

  it("fails on missing fields and on anything that isn't an object", () => {
    failsToDecrypt({});
    failsToDecrypt(null);
    failsToDecrypt("texto");
    failsToDecrypt({ encrypted_flow_data: "", encrypted_aes_key: "", initial_vector: "" });
  });

  it("fails when the private key is unusable", () => {
    const { body } = sealRequest(REQUEST, publicKey);
    expect(() => decryptFlowRequest(body, "not a key")).toThrow(FlowDecryptError);
  });
});
