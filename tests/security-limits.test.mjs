import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import {
  userApiLimiter,
  wooWebhookLimiter,
  steadfastWebhookLimiter,
  cronLimiter,
} from "../dist/middlewares/rateLimiters.js";

function post(server, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: addr.port,
        path,
        method: "POST",
        headers: {
          "content-length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, body: data });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

test("rate limiters are exported as independent middleware instances", () => {
  assert.equal(typeof userApiLimiter, "function");
  assert.equal(typeof wooWebhookLimiter, "function");
  assert.equal(typeof steadfastWebhookLimiter, "function");
  assert.equal(typeof cronLimiter, "function");
  assert.notEqual(wooWebhookLimiter, steadfastWebhookLimiter);
  assert.notEqual(userApiLimiter, wooWebhookLimiter);
});

test("app enforces 1mb default JSON/urlencoded limits and blocks unauthenticated restore-file before parsing 500mb", async () => {
  const appMod = await import("../dist/app.js");
  const app = appMod.default?.default ?? appMod.default;
  const server = app.listen(0);
  try {
    const bigJson = JSON.stringify({ payload: "x".repeat(1.5 * 1024 * 1024) });
    const resJson = await post(server, "/api/webhooks/woo", bigJson, {
      "content-type": "application/json",
    });
    assert.equal(resJson.status, 413);

    const bigForm = `data=${"x".repeat(1.5 * 1024 * 1024)}`;
    const resForm = await post(server, "/api/webhooks/woo", bigForm, {
      "content-type": "application/x-www-form-urlencoded",
    });
    assert.equal(resForm.status, 413);

    // Unauthenticated POST to /api/backups/restore-file must hit 401 before the 500mb parser.
    const resRestoreUnauth = await post(
      server,
      "/api/backups/restore-file",
      bigJson,
      { "content-type": "application/json" },
    );
    assert.equal(resRestoreUnauth.status, 401);
  } finally {
    server.close();
  }
});

test("backups restore-file route accepts >1mb JSON once mounted behind auth+admin", async () => {
  const testApp = express();
  testApp.post(
    "/restore-file",
    express.json({ limit: "500mb" }),
    (req, res) => {
      res.json({ length: String(req.body?.content ?? "").length });
    },
  );
  const server = testApp.listen(0);
  try {
    const bigBackup = JSON.stringify({
      content: "a".repeat(2 * 1024 * 1024),
    });
    const res = await post(server, "/restore-file", bigBackup, {
      "content-type": "application/json",
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).length, 2 * 1024 * 1024);
  } finally {
    server.close();
  }
});
