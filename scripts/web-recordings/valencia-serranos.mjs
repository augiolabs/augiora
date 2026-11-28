// The Serranos Towers as a gate of the medieval wall, quoted from the official tourist-board page.
//   npm run clip -- record-web scripts/web-recordings/valencia-serranos.mjs --slug valencia-sightseeing --name serranos-gate --mobile
// Visit València (the city's tourist board, English).

const URL =
  "https://www.visitvalencia.com/en/what-to-do-valencia/valencian-culture/monuments-in-valencia/serranos-towers";
const MARKS = [
  { how: "highlight", text: "commissioned Pere Balaguer to build a new monumental gate", label: "monumental-gate" },
  { how: "highlight", text: "flanked the main entrance to the city from Aragón", label: "main-entrance" },
];

/** Not recorded: open the page, close the cookie banner, check the passages are there, start at the top. */
export async function setup(r) {
  await r.page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await r.wait(2500);
  const closed = await r.dismissCookies();
  console.log(`${URL}: cookie banner ${closed ? `closed with "${closed}"` : "not found"}`);
  for (const m of MARKS) {
    const found = await r.page.evaluate((t) => Boolean(window.__aguWeb.find(t)), m.text);
    if (!found) throw new Error(`${URL}: passage ${JSON.stringify(m.text)} not found`);
  }
  // Scroll through once so lazy images and the sticky header settle before the take, then back to the top.
  await r.page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
      scrollTo({ top: y, behavior: "instant" });
      await new Promise((ok) => setTimeout(ok, 120));
    }
    scrollTo({ top: 0, behavior: "instant" });
  });
  await r.wait(800);
}

/** Recorded (under 15 s): scroll to each passage and mark it. */
export default async function (r) {
  await r.wait(600);
  for (const m of MARKS) await r[m.how]({ text: m.text }, { label: m.label });
  await r.wait(1500);
}
