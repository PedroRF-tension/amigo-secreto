import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { proxy } from "../src/proxy";

const BANNER = "public/whatsapp/template-header.jpg";

/** Reads a JPEG's start-of-frame segment: precision, height, width and how many color components. */
function jpegFrame(file: Buffer) {
  expect(file.subarray(0, 2).toString("hex")).toBe("ffd8");
  let offset = 2;
  while (offset < file.length) {
    const marker = file[offset + 1];
    const isFrame = marker >= 0xc0 && marker <= 0xc2;
    if (isFrame) {
      return {
        precision: file[offset + 4],
        height: file.readUInt16BE(offset + 5),
        width: file.readUInt16BE(offset + 7),
        components: file[offset + 9],
      };
    }
    offset += 2 + file.readUInt16BE(offset + 2);
  }
  throw new Error("No start-of-frame marker");
}

describe("the template banner", () => {
  it("is what Meta accepts: an 8-bit RGB JPEG of at most 5 MB, at 1.91:1", () => {
    const file = readFileSync(BANNER);
    expect(file.length).toBeLessThanOrEqual(5 * 1024 * 1024);
    const frame = jpegFrame(file);
    expect(frame.precision).toBe(8);
    expect(frame.components).toBe(3);
    expect(frame.width / frame.height).toBeCloseTo(1.91, 2);
    expect(frame.width).toBeLessThanOrEqual(4096);
  });

  it("is reachable without a session, because Meta fetches it at send time", () => {
    const response = proxy(new NextRequest("https://amigosecreto.tension.cloud/whatsapp/template-header.jpg"));
    expect(response.headers.get("location")).toBeNull();
    expect(response.status).toBe(200);
  });

  it("doesn't open anything else up", () => {
    for (const path of ["/", "/eventos", "/whatsapp-outra", "/api/eventos"]) {
      const response = proxy(new NextRequest(`https://amigosecreto.tension.cloud${path}`));
      expect(response.headers.get("location")).toContain("/entrar");
    }
  });
});
