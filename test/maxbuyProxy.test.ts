import { afterEach, describe, expect, it, vi } from "vitest";

import { fireMaxbuyEvaluateBackground } from "../src/app/maxbuyProxy";
import type { Env } from "../src/types/env";
import { dispatchMaxbuy } from "../workers/maxbuy-worker/src/routes";

// No test here reaches the database, and the real client can't be created on Node 20 (CI).
vi.mock("../src/persistence/supabase", () => ({ getSupabaseClient: () => ({}) }));

const SECRET = "maxbuy-secret";

function envAnswering(answer: (request: Request) => Response | Promise<Response>): Env {
  return {
    MAXBUY_EVALUATE_ENABLED: "true",
    MAXBUY_WORKER_SECRET: SECRET,
    MAXBUY_WORKER: {
      fetch: (url: string, init: RequestInit) => Promise.resolve(answer(new Request(url, init))),
    },
  } as unknown as Env;
}

/** The real Max buy worker, so a change to its error shape fails here. */
const realWorker = (request: Request) =>
  dispatchMaxbuy(request, {
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    INTEL_WORKER_URL: "",
    INTEL_WORKER_SECRET: "intel-secret",
    MAXBUY_SERVICE_SECRET: SECRET,
    MAXBUY_EVALUATE_ENABLED: "true",
  });

async function logged(env: Env, body: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  await fireMaxbuyEvaluateBackground(env, "ingest-system", body);
  return spy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
}

const CAR = {
  year: 2021,
  make: "ford",
  model: "f-150",
  region: "miami_fl",
  normalized_listing_id: "11111111-1111-4111-8111-111111111111",
};

describe("fireMaxbuyEvaluateBackground refusal logging", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the field when the worker does not know the region", async () => {
    expect(await logged(envAnswering(realWorker), { ...CAR, region: "honolulu_hi" })).toEqual([
      {
        event: "app.maxbuy_async.failed",
        status: 400,
        reason: "validation_error (region: invalid_enum_value)",
        region: "honolulu_hi",
        normalizedListingId: CAR.normalized_listing_id,
      },
    ]);
  });

  it("gives the worker's message when the VIN is bad", async () => {
    const [entry] = await logged(envAnswering(realWorker), { ...CAR, vin: "W1NYC7HJ9MX451401" });
    expect(entry).toMatchObject({
      status: 400,
      vin: "W1NYC7HJ9MX451401",
      reason: "invalid_vin (VIN must be 17 characters with valid check digit)",
    });
  });

  it("still logs the status when the answer is not JSON", async () => {
    const env = envAnswering(() => new Response("<html>", { status: 502 }));
    expect((await logged(env, CAR))[0]).toMatchObject({
      event: "app.maxbuy_async.failed",
      status: 502,
      reason: "unreadable_response",
    });
  });

  it("keeps a long message short", async () => {
    const env = envAnswering(() =>
      Response.json({ ok: false, error: "internal_error", message: "x".repeat(5_000) }, { status: 500 }),
    );
    expect(String((await logged(env, CAR))[0]?.["reason"])).toHaveLength(300);
  });

  it("does not log a failure when the worker accepts the car", async () => {
    const env = envAnswering(() => Response.json({ ok: true, data: {} }));
    expect((await logged(env, CAR)).map((e) => e["event"])).toEqual(["app.maxbuy_async.ok"]);
  });
});
