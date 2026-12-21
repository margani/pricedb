// #263: re-stamped closes, day-based change and whole-day date params
import { describe, expect, it } from "vitest";
import { change, history, ohlc } from "../src/api";
import { saveRows } from "../src/db";
import { dailyCloses } from "../src/indicators";
import { parseDateParam } from "../src/time";
import { sqliteDb } from "./sqlite";

const MIGRATIONS = ["0001_init.sql", "0002_alerts.sql", "0003_price_alerts.sql", "0004_usage.sql", "0005_rial_prices.sql", "0006_backfill_daily.sql", "0007_indicator_alerts.sql", "0008_backfill_tedpix.sql"];
const KEY = "price_dollar_rl";
const PAIR = { symbol: "usd", base: "irr" };

// tgju's "YYYY-MM-DD 00:00:00" (Tehran) is 20:30Z of the day before
const row = (ts, price) => ({ symbol: KEY, ts, price, high: price, low: price, raw: "" });
const open19 = row("2026-12-19T08:00:00.000Z", 100);
const close19 = row("2026-12-19T16:29:00.000Z", 110);
const copy19 = row("2026-12-18T20:30:00.000Z", 110);
const close20 = row("2026-12-20T16:29:00.000Z", 120);
const close21 = row("2026-12-21T15:29:00.000Z", 130);

function db() {
  const d = sqliteDb(MIGRATIONS);
  d.sqlite.exec("DELETE FROM prices; DELETE FROM latest;");
  return d;
}

// Rows stored before the fix, inserted directly
function stored(d, granularity, rows) {
  const insert = d.sqlite.prepare("INSERT INTO prices (symbol, granularity, ts, price, high, low, raw) VALUES (?, ?, ?, ?, ?, ?, '')");
  rows.forEach((r) => insert.run(r.symbol, granularity, r.ts, r.price, r.high, r.low));
}

const count = (d) => d.sqlite.prepare("SELECT COUNT(*) AS n FROM prices WHERE symbol = ?").get(KEY).n;
const query = (text) => new URLSearchParams(text);

describe("re-stamped closes", () => {
  it("are not saved when a later price is already known", async () => {
    const d = db();
    await saveRows(d, [close19], "daily", close19.ts);
    await saveRows(d, [copy19], "daily", close20.ts);
    expect(count(d)).toBe(1);
  });

  it("are saved when they are the newest price there is", async () => {
    const d = db();
    await saveRows(d, [copy19], "daily", copy19.ts);
    expect(count(d)).toBe(1);
  });

  it("do not become the OHLC open", async () => {
    const d = db();
    stored(d, "hourly", [copy19, open19, close19]);
    const body = await (await ohlc(d, PAIR, query("from=2026-12-19&to=2026-12-19"))).json();
    expect(body.result).toEqual([{ time: "2026-12-19T00:00:00.000Z", open: 100, high: 110, low: 100, close: 110 }]);
  });

  it("do not count a day twice in history or moving averages", async () => {
    const d = db();
    stored(d, "daily", [copy19, close19, close20]);
    const body = await (await history(d, PAIR, query("from=2026-12-01&to=2026-12-31"))).json();
    expect(body.result.map((p) => p.price)).toEqual([110, 120]);
    expect(await dailyCloses(d, KEY, 5)).toEqual([110, 120]);
  });

  it("still stand in for a day without any other record", async () => {
    const d = db();
    stored(d, "daily", [copy19]);
    expect(await dailyCloses(d, KEY, 5)).toEqual([110]);
  });
});

describe("change", () => {
  it("compares 1d with the previous day's close at any time of day", async () => {
    const d = db();
    stored(d, "daily", [close19, close20]);
    await saveRows(d, [close21], "hourly", close21.ts);
    const body = await (await change(d, PAIR, query("period=1d,2d"), new Date("2026-12-21T15:52:00Z"))).json();
    expect(body.changes.map((c) => c.price)).toEqual([120, 110]);
  });
});

describe("date params", () => {
  it("cover the whole Tehran day", async () => {
    const d = db();
    stored(d, "daily", [close19, close20]);
    const body = await (await history(d, PAIR, query("from=2026-12-19&to=2026-12-19"))).json();
    expect(body.result.map((p) => p.price)).toEqual([110]);
  });

  it("leaves a full timestamp as it is", () => {
    expect(parseDateParam("2026-12-19T10:00:00Z", null, { end: true }).toJSON()).toBe("2026-12-19T10:00:00.000Z");
  });
});
