export const MAX_IMAGE_SIDE = 4096;

export function validateViewportOptions({ region, scale })
{
  if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0))
  {
    throw new Error("scale must be a positive finite number");
  }
  if (region === undefined) return;
  if (!region || !["page", "image"].includes(region.space) ||
      ![region.x, region.y, region.width, region.height].every(Number.isFinite) ||
      region.width <= 0 || region.height <= 0 || !Number.isFinite(region.x + region.width) ||
      !Number.isFinite(region.y + region.height))
  {
    throw new Error("region needs space page or image, finite x and y, and positive width and height");
  }
}

export function viewport(region, scale, fit = false)
{
  const factor = fit ? Math.min(scale ?? 1, MAX_IMAGE_SIDE / Math.max(region.width, region.height)) : scale ?? 1;
  const width = Math.max(1, Math.round(region.width * factor));
  const height = Math.max(1, Math.round(region.height * factor));
  if (![width, height].every(Number.isFinite) || Math.max(width, height) > MAX_IMAGE_SIDE)
  {
    throw new Error("Preview exceeds 4096 pixels per side. Select a smaller region or scale.");
  }
  const scaleX = width / region.width, scaleY = height / region.height;
  const matrix = { scaleX, scaleY, offsetX: -region.x * scaleX, offsetY: -region.y * scaleY };
  if (!Object.values(matrix).every(Number.isFinite)) throw new Error("Invalid preview transform");
  return { width, height, matrix };
}

export function mapRect(region, matrix, space)
{
  return { space, x: region.x * matrix.scaleX + matrix.offsetX, y: region.y * matrix.scaleY + matrix.offsetY,
    width: region.width * matrix.scaleX, height: region.height * matrix.scaleY };
}

export function inverseMatrix({ scaleX, scaleY, offsetX, offsetY })
{
  return { scaleX: 1 / scaleX, scaleY: 1 / scaleY, offsetX: -offsetX / scaleX, offsetY: -offsetY / scaleY };
}

export function composeMatrices(first, second)
{
  return { scaleX: first.scaleX * second.scaleX, scaleY: first.scaleY * second.scaleY,
    offsetX: first.offsetX * second.scaleX + second.offsetX, offsetY: first.offsetY * second.scaleY + second.offsetY };
}
