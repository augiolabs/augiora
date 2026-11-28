import type { Page } from "@playwright/test";

export const PHONE = { width: 390, height: 844 };
export const DESKTOP = { width: 1280, height: 800 };

type Agu = {
  parts(): {
    n: number;
    durationSec: number;
    pauses: number[];
    title: string;
    elements: { t0: number; t1: number }[];
  }[];
  ops(i: number, t: number, level?: number): unknown[];
  audioTime(): number;
  audioPaused(): boolean;
  activePart(): number;
  seek(n: number, t: number): void;
  clips(): { key: string; time: number; paused: boolean; ready: number }[];
};
declare global {
  interface Window {
    __agu: Agu;
  }
}

export async function ready(page: Page, path = "/?poll=500"): Promise<void> {
  await page.goto(path);
  await page.waitForFunction(() => window.__agu && window.__agu.parts().length > 0);
  await page.waitForSelector('.part[data-n="1"] canvas:not(.unplayed)');
}

/** Number of canvas pixels that differ from the board colour. */
export function inkPixels(page: Page, n = 1): Promise<number> {
  return page.evaluate((n) => {
    const c = document.querySelector<HTMLCanvasElement>(`.part[data-n="${n}"] canvas`)!;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let count = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (Math.abs(d[i]! - 0x10) + Math.abs(d[i + 1]! - 0x11) + Math.abs(d[i + 2]! - 0x12) > 24) count++;
    }
    return count;
  }, n);
}
