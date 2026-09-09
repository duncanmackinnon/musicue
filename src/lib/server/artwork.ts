import "server-only";

export type ArtworkMetadata = {
  contentType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
  extension: "png" | "jpg" | "webp" | "svg";
};

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => bytes[index] === value);
}

export function inspectArtwork(bytes: Uint8Array): ArtworkMetadata {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { contentType: "image/png", extension: "png" };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { contentType: "image/jpeg", extension: "jpg" };
  }
  if (
    bytes.length >= 12
    && new TextDecoder("ascii").decode(bytes.slice(0, 4)) === "RIFF"
    && new TextDecoder("ascii").decode(bytes.slice(8, 12)) === "WEBP"
  ) {
    return { contentType: "image/webp", extension: "webp" };
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trimStart();
  if (!text.startsWith("<svg") && !/^<\?xml[\s\S]*?<svg[\s>]/u.test(text)) {
    throw new Error("Artwork must be a PNG, JPEG, WebP, or SVG image");
  }
  if (
    /<(?:script|foreignObject|iframe|object|embed)\b/iu.test(text)
    || /\son[a-z]+\s*=/iu.test(text)
    || /(?:javascript|data:text\/html)\s*:/iu.test(text)
    || /<!DOCTYPE|<!ENTITY/iu.test(text)
  ) {
    throw new Error("SVG artwork contains unsupported active content");
  }
  return { contentType: "image/svg+xml", extension: "svg" };
}

export async function storedObjectBytes(body: Uint8Array | ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
}
