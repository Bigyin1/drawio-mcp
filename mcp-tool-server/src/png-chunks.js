// node:zlib.crc32 is unavailable on the npm server's Node 18 baseline.
import crc32 from "pako/lib/zlib/crc32.js";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function encodePngChunk(type, data)
{
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4, 4, "ascii");
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(0, chunk, data.length + 4, 4) >>> 0, chunk.length - 4);
  return chunk;
}

export function* pngChunks(png)
{
  if (!png.subarray(0, 8).equals(SIGNATURE) || png.toString("ascii", 12, 16) !== "IHDR")
  {
    throw new Error("Invalid PNG header");
  }

  for (let offset = SIGNATURE.length; offset + 12 <= png.length;)
  {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const end = offset + length + 12;

    if (end > png.length) break;
    if (png.readUInt32BE(end - 4) !== (crc32(0, png, length + 4, offset + 4) >>> 0))
    {
      throw new Error("Invalid PNG checksum in " + type);
    }

    yield { offset, type, data: png.subarray(offset + 8, end - 4), end };

    if (type === "IEND") return;
    offset = end;
  }

  throw new Error("PNG has a truncated chunk or no IEND");
}
