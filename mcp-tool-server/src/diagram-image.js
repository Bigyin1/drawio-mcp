import { constants, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { extname } from "node:path";
import { inspectXml } from "./inspect-xml.js";
import { pngChunks } from "./png-chunks.js";
import { svgToPng } from "./svg-raster.js";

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

function readSvg(bytes)
{
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" :
    bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  const svg = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  const { root } = inspectXml(svg, true);
  const colon = root.name.indexOf(":");
  const namespace = colon < 0 ? "xmlns" : "xmlns:" + root.name.slice(0, colon);
  if (root.name.slice(colon + 1) !== "svg" || root.attributes[namespace] !== "http://www.w3.org/2000/svg")
  {
    throw new Error("Expected an SVG image in the SVG namespace");
  }
  return { svg, root };
}

export async function getDiagramImage(path, format)
{
  const source = typeof path === "string" ? extname(path).toLowerCase().slice(1) : "";
  if (source !== "png" && source !== "svg")
  {
    throw new Error("Pass the path to a saved PNG or SVG image. For .drawio XML, use Draw.io: Export To… in VS Code first.");
  }
  if (format !== undefined && format !== "png" && format !== "svg")
  {
    throw new Error('format must be "png" or "svg"');
  }
  if (source === "png" && format === "svg")
  {
    throw new Error("SVG output requires a saved SVG. Use PNG output for this file.");
  }

  let bytes = readImage(path);
  let missingImages = 0;
  if (source === "png") validatePng(bytes);
  else
  {
    const { svg, root } = readSvg(bytes);
    if (format === "png")
    {
      ({ bytes, missingImages } = await svgToPng(svg, root));
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error("The generated PNG exceeds 8 MiB. Use SVG output or a smaller export.");
    }
  }
  const mimeType = (format ?? source) === "png" ? "image/png" : "image/svg+xml";
  const content = [{ type: "image", mimeType, data: bytes.toString("base64") }];
  if (missingImages)
  {
    content.push({ type: "text", text: "The PNG preview omits linked images. Embed the images in the SVG for offline rendering." });
  }
  return { content };
}
