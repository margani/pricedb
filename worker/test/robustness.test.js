// #264: source glitches, hanging fetches, double alerts and null MCP params
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchBonbastQuotes } from "../src/bonbast";
import { handleMessage } from "../src/mcp";
import { evaluatePriceAlerts } from "../src/price-alerts";
import { fetchSecondSourceUsd } from "../src/second-source";
import { fetchCurrentPrices, toPriceRow } from "../src/tgju";
import { sqliteDb } from "./sqlite";

const MIGRATIONS = ["0001_init.sql", "0002_alerts.sql", "0003_price_alerts.sql", "0004_usage.sql", "0005_rial_prices.sql", "0006_backfill_daily.sql", "0007_indicator_alerts.sql", "0008_backfill_tedpix.sql"];
const NOW = new Date("2026-12-21T16:00:00Z");
const record = (p, h, l) => toPriceRow("price_dollar_rl", { p, h, l, ts: "2026-12-21 12:00:00" }, NOW);

afterEach(() => vi.unstubAllGlobals());

describe("tgju ranges", () => {
  it("rejects a price far outside its low and high", () => {
    expect(record("1,069,800", "934,100", "1,069,800").error).toMatch(/outside/);
    expect(record("992,150", "992,200", "1,057,800").error).toMatch(/outside/);
  });

  it("widens the range for a small slip", () => {
    expect(record("101", "100", "90").row).toMatchObject({ price: 101, high: 101, low: 90 });
  });
});

describe("outbound fetches", () => {
  it("carry a timeout", async () => {
    const signals = [];
    const fetchImpl = async (url, init) => {
      signals.push(init?.signal);
      return new Response('param: "t" ');
    };
    await fetchCurrentPrices({ attempts: 1, fetchImpl }).catch(() => {});
    await fetchSecondSourceUsd({ fetchImpl }).catch(() => {});
    await fetchBonbastQuotes({ fetchImpl }).catch(() => {});
    expect(signals).toHaveLength(4);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });
});

describe("price alerts", () => {
  const env = { TELEGRAM_BOT_TOKEN: "test" };
  function db() {
    const d = sqliteDb(MIGRATIONS);
    d.sqlite.exec("INSERT INTO latest (symbol, ts, price, high, low, raw, fetched_at) VALUES ('price_dollar_rl', '2026-12-21', 2000, 2000, 2000, '', '2026-12-21')");
    d.sqlite.exec("INSERT INTO price_alerts (chat_id, symbol, direction, threshold, created_at) VALUES ('1', 'usd', 'above', 1000, '2026-12-21')");
    return d;
  }
  const triggered = (d) => d.sqlite.prepare("SELECT triggered FROM price_alerts").get().triggered;

  it("are sent once when two runs overlap", async () => {
    const send = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", send);
    const d = db();
    await Promise.all([evaluatePriceAlerts(d, env), evaluatePriceAlerts(d, env)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(triggered(d)).toBe(1);
  });

  it("stay armed when the send fails", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 429 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const d = db();
    await evaluatePriceAlerts(d, env);
    expect(triggered(d)).toBe(0);
  });
});

describe("MCP", () => {
  it.each(["initialize", "tools/call"])("answers %s with null params", async (method) => {
    const reply = await handleMessage({}, { jsonrpc: "2.0", id: 1, method, params: null });
    expect(reply.id).toBe(1);
  });
});
