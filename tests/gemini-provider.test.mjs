import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.startsWith(".") &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs") &&
      !specifier.endsWith(".js")
    ) {
      const resolved = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(resolved))) {
        return { url: resolved.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  GEMINI_REQUEST_TIMEOUT_MS,
  GEMINI_RETRY_CODES,
  GEMINI_RETRY_CONFIG,
  GeminiProviderError,
  buildGeminiClientOptions,
  buildGeminiRequestOptions,
  classifyGeminiError,
  generateAnswer,
  getHttpStatus,
} = await import("../src/services/rag/gemini-provider.ts");

const SAMPLE_MESSAGES = [
  { role: "system", content: "secret-system-prompt-sentinel" },
  { role: "user", content: "secret-user-prompt-sentinel" },
];

function withEnv(vars, fn) {
  const previous = {};
  for (const [key, value] of Object.entries(vars)) {
    previous[key] = process.env[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    });
}

test("timeout and retry configuration are finite, bounded, and exclude 400/401/403/404", () => {
  assert.ok(Number.isFinite(GEMINI_REQUEST_TIMEOUT_MS));
  assert.ok(GEMINI_REQUEST_TIMEOUT_MS > 0 && GEMINI_REQUEST_TIMEOUT_MS <= 60_000);

  const clientOptions = buildGeminiClientOptions("test-key");
  assert.equal(clientOptions.httpOptions?.timeout, GEMINI_REQUEST_TIMEOUT_MS);

  const requestOptions = buildGeminiRequestOptions();
  assert.equal(requestOptions.timeout_ms, GEMINI_REQUEST_TIMEOUT_MS);
  assert.equal(requestOptions.retries?.strategy, "attempt-count-backoff");
  if (requestOptions.retries?.strategy === "attempt-count-backoff") {
    assert.equal(requestOptions.retries.maxRetries, 2);
    assert.equal(requestOptions.retries.retryConnectionErrors, true);
  }
  assert.deepEqual(requestOptions.retry_codes, ["408", "5XX"]);
  assert.equal(GEMINI_RETRY_CONFIG.strategy, "attempt-count-backoff");
  assert.ok(!GEMINI_RETRY_CODES.includes("429"));
  assert.ok(!GEMINI_RETRY_CODES.includes("400"));
  assert.ok(!GEMINI_RETRY_CODES.includes("401"));
  assert.ok(!GEMINI_RETRY_CODES.includes("403"));
  assert.ok(!GEMINI_RETRY_CODES.includes("404"));
});

test("error classification maps 429 to rate_limit and timeouts or other errors to provider", () => {
  assert.deepEqual(classifyGeminiError({ status: 429 }), {
    category: "rate_limit",
    httpStatus: 429,
    fallbackEligible: true,
  });
  assert.deepEqual(classifyGeminiError({ statusCode: 429 }), {
    category: "rate_limit",
    httpStatus: 429,
    fallbackEligible: true,
  });
  assert.deepEqual(
    classifyGeminiError({ name: "ContinuationInterruptedError", cause: { status: 429 } }),
    { category: "rate_limit", httpStatus: 429, fallbackEligible: true }
  );

  const timeoutErr = Object.assign(new Error("Request timed out"), {
    name: "APIConnectionTimeoutError",
  });
  assert.deepEqual(classifyGeminiError(timeoutErr), {
    category: "provider",
    httpStatus: undefined,
    fallbackEligible: true,
  });
  assert.deepEqual(classifyGeminiError({ status: 408 }), {
    category: "provider",
    httpStatus: 408,
    fallbackEligible: true,
  });
  assert.deepEqual(classifyGeminiError({ status: 400 }), {
    category: "provider",
    httpStatus: 400,
    fallbackEligible: false,
  });
  assert.equal(getHttpStatus(null), undefined);
});

test("generateAnswer throws configuration error when GEMINI_API_KEY is missing", async () => {
  await withEnv({ GEMINI_API_KEY: "" }, async () => {
    await assert.rejects(
      () => generateAnswer(SAMPLE_MESSAGES),
      (error) => error instanceof GeminiProviderError && error.code === "configuration"
    );
  });
});

test("generateAnswer passes model, store: false, timeout, and retry options without extra retry loop", async () => {
  await withEnv(
    { GEMINI_API_KEY: "test-api-key-sentinel", GEMINI_MODEL: "" },
    async () => {
      let receivedClientOptions;
      let receivedParams;
      let receivedRequestOptions;
      let createCalls = 0;

      const result = await generateAnswer(SAMPLE_MESSAGES, {
        createClient: (options) => {
          receivedClientOptions = options;
          return {
            interactions: {
              async create(params, requestOptions) {
                createCalls += 1;
                receivedParams = params;
                receivedRequestOptions = requestOptions;
                return { output_text: "Generated answer [Source 1]." };
              },
            },
          };
        },
      });

      assert.equal(result, "Generated answer [Source 1].");
      assert.equal(createCalls, 1);
      assert.equal(receivedClientOptions.httpOptions?.timeout, GEMINI_REQUEST_TIMEOUT_MS);
      assert.equal(receivedParams.model, "gemini-3.8-flash");
      assert.equal(receivedParams.store, false);
      assert.deepEqual(receivedRequestOptions, buildGeminiRequestOptions());
    }
  );
});

test("generateAnswer classifies timeout and empty response errors and logs safe diagnostics only", async () => {
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);

  try {
    await withEnv({ GEMINI_API_KEY: "test-api-key-sentinel" }, async () => {
      let calls = 0;
      await assert.rejects(
        () =>
          generateAnswer(SAMPLE_MESSAGES, {
            createClient: () => ({
              interactions: {
                async create() {
                  calls += 1;
                  const err = new Error("timed out with test-api-key-sentinel");
                  err.name = "APIConnectionTimeoutError";
                  throw err;
                },
              },
            }),
          }),
        (error) => error instanceof GeminiProviderError && error.code === "provider"
      );
      assert.equal(calls, 1);

      await assert.rejects(
        () =>
          generateAnswer(SAMPLE_MESSAGES, {
            createClient: () => ({
              interactions: {
                async create() {
                  return { output_text: "   " };
                },
              },
            }),
          }),
        (error) => error instanceof GeminiProviderError && error.code === "empty_response"
      );
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(logged.length, 2);
  const serialized = JSON.stringify(logged);
  assert.ok(!serialized.includes("test-api-key-sentinel"));
  assert.ok(!serialized.includes("secret-system-prompt-sentinel"));
  assert.ok(!serialized.includes("secret-user-prompt-sentinel"));
  assert.equal(logged[0][1].category, "provider");
  assert.equal(logged[0][1].errorName, "APIConnectionTimeoutError");
  assert.equal(typeof logged[0][1].durationMs, "number");
  assert.equal(logged[1][1].category, "empty_response");
  assert.equal(typeof logged[1][1].durationMs, "number");
});
