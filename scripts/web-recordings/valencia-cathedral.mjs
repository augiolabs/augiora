// The Holy Chalice in Valencia Cathedral, quoted from the official tourist-board page instead of told from memory.
//   npm run clip -- record-web scripts/web-recordings/valencia-cathedral.mjs --slug valencia-sightseeing --name cathedral-chalice --mobile
// Visit València (the city's tourist board, English).

const URL =
  "https://www.visitvalencia.com/en/what-to-do-valencia/valencian-culture/monuments-in-valencia/catedral-valencia-cathedral";
const MARKS = [
  {
    how: "highlight",
    text: "It houses the chalice believed to have been used by Jesus at the Last Supper",
    label: "last-supper",
  },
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
