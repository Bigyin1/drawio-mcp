import { deflateSync, inflateSync } from "node:zlib";
import { encodePngChunk, pngChunks } from "../src/png-chunks.js";

const MAX_METADATA = 64 * 1024 * 1024;
const DIAGRAM_KEYS = ["mxfile", "mxGraphModel"];

export function embedPngDiagram(png, xml)
{
  const { end } = pngChunks(png).next().value;
  const text = Buffer.from(encodeURIComponent(xml));
  if (text.length > MAX_METADATA) throw new Error("PNG diagram metadata is too large");
  const data = Buffer.concat([Buffer.from("mxfile\0\0"), deflateSync(text)]);
  const chunk = encodePngChunk("zTXt", data);
  return Buffer.concat([png.subarray(0, end), chunk, png.subarray(end)]);
}

export function readPngDiagram(png)
{
  for (const chunk of pngChunks(png))
  {
    if (chunk.type === "IDAT") break;
    if (chunk.type !== "tEXt" && chunk.type !== "zTXt") continue;

    const separator = chunk.data.indexOf(0);
    if (separator <= 0 || !DIAGRAM_KEYS.includes(chunk.data.toString("ascii", 0, separator))) continue;

    const payload = chunk.data.subarray(separator + 1);
    if (payload.length > MAX_METADATA) throw new Error("PNG diagram metadata is too large");

    if (chunk.type === "zTXt" && payload[0] !== 0)
    {
      throw new Error("Unknown PNG diagram compression method");
    }

    const bytes = chunk.type === "zTXt"
      ? inflateSync(payload.subarray(1), { maxOutputLength: MAX_METADATA })
      : payload;
    const xml = bytes.toString("utf8").trim();
    return xml.startsWith("<") ? xml : decodeURIComponent(xml);
  }

  throw new Error("PNG has no embedded draw.io diagram");
}
