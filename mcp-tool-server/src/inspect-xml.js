import { SaxesParser } from "saxes";

const MAX_XML_LENGTH = 64 * 1024 * 1024;

export function inspectXml(xml, allowSvgDoctype = false)
{
  if (xml.length > MAX_XML_LENGTH) throw new Error("Diagram XML is too large");

  const parser = new SaxesParser();
  let root;
  let depth = 0;
  let hasPage = false;

  parser.on("doctype", function(value)
  {
    // Draw.io may write an external SVG declaration. The parser does
    // not resolve it, and draw.io models do not use document types.
    if (!allowSvgDoctype || !/^\s*svg\s+(?:PUBLIC|SYSTEM)\s+[^\[\]]+$/i.test(value))
    {
      throw new Error("Unexpected XML document type");
    }
  });
  parser.on("opentag", function(tag)
  {
    if (depth === 0) root = tag;
    if (depth === 1 && tag.name === "diagram") hasPage = true;
    depth++;
  });
  parser.on("closetag", function() { depth--; });
  parser.write(xml).close();
  return { root, hasPage };
}
