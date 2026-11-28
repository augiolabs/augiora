// The Mercado Central's opening days, shown on its official pages instead of stated as a fact that can change.
//   npm run clip -- record-web scripts/web-recordings/valencia-mercado.mjs --slug valencia-sightseeing --name mercado-hours --mobile
// Tries Visit València (the city's tourist board, English) first, then the market's own site (Spanish).

const SOURCES = [
  {
    url: "https://www.visitvalencia.com/en/what-to-do-valencia/valencian-culture/monuments-in-valencia/central-market",
    heading: "Business hours",
    hours: "Monday to Saturday 07:30 - 15:00",
    closed: "Closing days Sunday",
  },
  {
    url: "https://www.mercadocentralvalencia.es/",
    heading: "Horario del mercado",
    hours: "De lunes a sábado de 7.30 a 15.00h",
  },
];

let source;

/** Not recorded: open the page, close the cookie banner, check the passage is there, start at the top. */
export async function setup(r) {
  for (const s of SOURCES) {
    try {
      await r.page.goto(s.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      await r.wait(2500);
      const closed = await r.dismissCookies();
      console.log(`${s.url}: cookie banner ${closed ? `closed with "${closed}"` : "not found"}`);
      const found = await r.page.evaluate((t) => Boolean(window.__aguWeb.find(t)), s.hours);
      if (found) {
        source = s;
        break;
      }
      console.warn(`${s.url}: passage ${JSON.stringify(s.hours)} not found, trying the next source`);
    } catch (e) {
      console.warn(`${s.url}: ${e.message}, trying the next source`);
    }
  }
  if (!source) throw new Error("no official page showed the opening hours");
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

/** Recorded (about 10 s): scroll to the hours, underline the heading, highlight the days and times and the closing day. */
export default async function (r) {
  await r.wait(600);
  await r.underline({ text: source.heading }, { label: "hours-heading" });
  await r.highlight({ text: source.hours }, { label: "opening-hours" });
  if (source.closed) await r.highlight({ text: source.closed }, { label: "closing-days" });
  await r.wait(1500);
}
