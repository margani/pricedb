// #267 and follow-ups of #263/#264
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateAlert } from "../src/alerts";
import { change } from "../src/api";
import { saveRows } from "../src/db";
import { staleSymbols } from "../src/update";
import { sqliteDb } from "./sqlite";

const MIGRATIONS = ["0001_init.sql", "0002_alerts.sql", "0003_price_alerts.sql", "0004_usage.sql", "0005_rial_prices.sql", "0006_backfill_daily.sql", "0007_indicator_alerts.sql", "0008_backfill_tedpix.sql"];
const NOW = new Date("2026-12-21T16:00:00Z");
const row = (symbol, ts, price) => ({ symbol, ts, price, high: price, low: price, raw: "" });

function db() {
  const d = sqliteDb(MIGRATIONS);
  d.sqlite.exec("DELETE FROM prices; DELETE FROM latest;");
  return d;
}

afterEach(() => vi.unstubAllGlobals());

describe("a symbol that stopped updating", () => {
  it("is named, unlike one that traded recently", async () => {
    const d = db();
    await saveRows(d, [row("bourse", "2026-11-14T11:03:00.000Z", 1), row("price_dollar_rl", "2026-12-18T16:00:00.000Z", 1)], "hourly", NOW.toISOString());
    expect(await staleSymbols(d, NOW)).toEqual(["bourse (since 2026-11-14)"]);
  });

  it("reports no change over the last day", async () => {
    const d = db();
    await saveRows(d, [row("bourse", "2026-11-10T11:00:00.000Z", 100)], "daily", NOW.toISOString());
    await saveRows(d, [row("bourse", "2026-11-14T11:00:00.000Z", 110)], "daily", NOW.toISOString());
    const body = await (await change(d, { symbol: "tedpix", base: "points" }, new URLSearchParams("period=1d"), NOW)).json();
    expect(body.changes[0].change).toBe(0);
  });
});

describe("a day with only the re-stamped close", () => {
  it("keeps it in the daily history although hourly prices are newer", async () => {
    const d = db();
    await saveRows(d, [row("price_dollar_rl", "2026-12-20T16:29:00.000Z", 1)], "hourly", NOW.toISOString());
    await saveRows(d, [row("price_dollar_rl", "2026-12-19T20:30:00.000Z", 1)], "daily", NOW.toISOString());
    expect(d.sqlite.prepare("SELECT COUNT(*) AS n FROM prices WHERE granularity = 'daily'").get().n).toBe(1);
  });
});

describe("operational alerts", () => {
  it("are sent once when two runs overlap", async () => {
    const send = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", send);
    const env = { TELEGRAM_BOT_TOKEN: "test", TELEGRAM_CHAT_ID: "1" };
    const d = db();
    const run = () => updateAlert(d, env, "update", true, "boom", NOW);
    await Promise.all([run(), run()]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
