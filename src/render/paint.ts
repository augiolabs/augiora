import type { DrawOp } from "./frame";

/** A pane's current picture (video frame, poster or photo), or null while nothing can be drawn. */
export type MediaSource = (key: string) => CanvasImageSource | null;

/** Thin mapping of draw operations to canvas calls. */
export function paint(ctx: CanvasRenderingContext2D, ops: DrawOp[], media: MediaSource = () => null): void {
  for (const o of ops) {
    ctx.globalAlpha = o.opacity;
    if (o.type === "video" || o.type === "image") {
      const img = media(o.key);
      if (img && o.sw > 0 && o.sh > 0) ctx.drawImage(img, o.sx, o.sy, o.sw, o.sh, o.dx, o.dy, o.dw, o.dh);
      else {
        ctx.fillStyle = o.color;
        ctx.fillRect(o.dx, o.dy, o.dw, o.dh);
      }
    } else if (o.type === "line") {
      ctx.strokeStyle = o.color;
      ctx.lineWidth = o.width;
      ctx.lineCap = "round";
      ctx.setLineDash(o.dash ?? []);
      ctx.beginPath();
      ctx.moveTo(o.x1, o.y1);
      ctx.lineTo(o.x2, o.y2);
      ctx.stroke();
    } else if (o.type === "poly") {
      ctx.fillStyle = o.color;
      ctx.beginPath();
      o.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
    } else if (o.type === "rect") {
      ctx.strokeStyle = o.color;
      ctx.lineWidth = o.width;
      ctx.setLineDash([]);
      ctx.strokeRect(o.x, o.y, o.w, o.h);
    } else {
      ctx.fillStyle = o.color;
      ctx.font = o.font;
      ctx.textAlign = o.align;
      ctx.textBaseline = "alphabetic";
      ctx.letterSpacing = `${o.letterSpacing ?? 0}px`;
      ctx.fillText(o.text, o.x, o.y);
    }
  }
  ctx.globalAlpha = 1;
  ctx.setLineDash([]);
}
