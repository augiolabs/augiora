import { paint, type MediaSource } from "../render/paint";
import type { DrawOp } from "../render/frame";
import { H, W, activeTheme } from "../render/theme";

/** `paint` does not clear, so each frame starts by filling the board colour. */
export function drawFrame(ctx: CanvasRenderingContext2D, ops: DrawOp[], media?: MediaSource): void {
  ctx.globalAlpha = 1;
  ctx.fillStyle = activeTheme().bg;
  ctx.fillRect(0, 0, W, H);
  paint(ctx, ops, media);
}
