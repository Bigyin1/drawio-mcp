import elkSource from "./.assets/drawio-elk.js" with { type: "text" };
import drawioViewer from "./.assets/drawio-viewer.tar.gz" with { type: "file" };
import libavoidWasm from "../vendor/libavoid/libavoid.wasm" with { type: "file" };
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm" with { type: "file" };
import sansRegular from "../vendor/liberation-sans/LiberationSans-Regular.ttf" with { type: "file" };
import sansBold from "../vendor/liberation-sans/LiberationSans-Bold.ttf" with { type: "file" };
import sansItalic from "../vendor/liberation-sans/LiberationSans-Italic.ttf" with { type: "file" };
import sansBoldItalic from "../vendor/liberation-sans/LiberationSans-BoldItalic.ttf" with { type: "file" };
import packageInfo from "../package.json";
import shapeIndex from "../../shape-search/search-index.json" with { type: "text" };
import xmlReference from "../../shared/xml-reference.md" with { type: "text" };
import xmlEssentials from "../../shared/xml-essentials.md" with { type: "text" };
import mermaidReference from "../../shared/mermaid-reference.md" with { type: "text" };
import { convertSource } from "../../shared/convert/index.js";
import { configureStandalone } from "../src/runtime.js";
import * as files from "./files.js";
import { firefoxRenderer } from "./firefox-render.js";
import { renderModelPreview, savedImageViewport } from "./model-preview.js";

configureStandalone({
  packageInfo,
  elkSource,
  libavoidWasm,
  svgAssets: { wasm: resvgWasm, fonts: [sansRegular, sansBold, sansItalic, sansBoldItalic] },
  imageHooks: { renderDiagram: firefoxRenderer(drawioViewer), renderModelPreview, savedImageViewport },
  shapeIndex,
  references:
  {
    "xml-reference.md": xmlReference,
    "xml-essentials.md": xmlEssentials,
    "mermaid-reference.md": mermaidReference,
  },
  convertSource,
  files,
});

await import("../src/index.js");
