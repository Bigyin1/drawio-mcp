import { constants, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { extname } from "node:path";
import { inspectXml } from "./inspect-xml.js";
import { pngChunks } from "./png-chunks.js";

// MCP image content carries a second, base64-encoded copy of the input.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function readImage(path)
{
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try
  {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Expected a regular image file");
    const { size, mtimeMs } = stat;
    if (size > MAX_IMAGE_BYTES) throw new Error("The image exceeds 8 MiB. Use a smaller saved export.");
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;)
    {
      const n = readSync(fd, bytes, offset, size - offset, offset);
      if (!n) throw new Error("Image changed while reading. Retry after saving.");
      offset += n;
    }
    const after = fstatSync(fd);
    if (after.size !== size || after.mtimeMs !== mtimeMs) throw new Error("Image changed while reading. Retry after saving.");
    return bytes;
  }
  finally
  {
    closeSync(fd);
  }
}

function validatePng(bytes)
{
  let hasPixels = false;
  for (const { type, data, offset, end } of pngChunks(bytes))
  {
    if (offset === 8 && (data.length !== 13 || !data.readUInt32BE(0) || !data.readUInt32BE(4)))
    {
      throw new Error("Invalid PNG image dimensions or header");
    }
    if (type === "IDAT" && data.length) hasPixels = true;
    if (type === "IEND" && (!hasPixels || data.length || end !== bytes.length))
    {
      throw new Error("Invalid PNG image data or end chunk");
    }
  }
}

function validateSvg(bytes)
{
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const { root } = inspectXml(new TextDecoder(encoding, { fatal: true }).decode(bytes), true);
  const colon = root.name.indexOf(":");
  const namespace = colon < 0 ? "xmlns" : "xmlns:" + root.name.slice(0, colon);
  if (root.name.slice(colon + 1) !== "svg" || root.attributes[namespace] !== "http://www.w3.org/2000/svg")
  {
    throw new Error("Expected an SVG image in the SVG namespace");
  }
}

export function getDiagramImage(path)
{
  const extension = typeof path === "string" ? extname(path).toLowerCase() : "";
  if (extension !== ".png" && extension !== ".svg")
  {
    throw new Error("Pass the path to a saved PNG or SVG image. For .drawio XML, use Draw.io: Export To… in VS Code first.");
  }
  const bytes = readImage(path);
  if (extension === ".png") validatePng(bytes);
  else validateSvg(bytes);
  return { type: "image", mimeType: extension === ".png" ? "image/png" : "image/svg+xml", data: bytes.toString("base64") };
}
