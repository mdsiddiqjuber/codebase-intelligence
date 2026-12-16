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
  DEFAULT_GROQ_MODEL,
  GROQ_CHAT_COMPLETIONS_ENDPOINT,
  GROQ_REQUEST_TIMEOUT_MS,
  generateGroqAnswer,
} = await import("../src/services/llm/groq-provider.ts");
const { generateWithFallback } = await import("../src/services/llm/llm-orchestrator.ts");
const { LlmProviderError } = await import("../src/services/llm/types.ts");
const { answerFromContext } = await import("../src/services/rag/answer-from-context.ts");
const {
  GeminiProviderError,
  generateAnswer: generateGeminiAnswer,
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

test("1. Gemini success: Groq is never called", async () => {
  let primaryCalls = 0;
  let fallbackCalls = 0;

  const answer = await generateWithFallback(SAMPLE_MESSAGES, {
    generatePrimary: async () => {
      primaryCalls += 1;
      return "Gemini answer [Source 1].";
    },
    generateFallback: async () => {
      fallbackCalls += 1;
      return "Groq answer [Source 1].";
    },
  });

  assert.equal(answer, "Gemini answer [Source 1].");
  assert.equal(primaryCalls, 1);
  assert.equal(fallbackCalls, 0);
});

test("2. Gemini 429: Groq fallback is attempted", async () => {
  await withEnv({ GEMINI_API_KEY: "gemini-key-sentinel" }, async () => {
    let fallbackCalls = 0;

    const answer = await generateWithFallback(SAMPLE_MESSAGES, {
      generatePrimary: (messages) =>
        generateGeminiAnswer(messages, {
          createClient: () => ({
            interactions: {
              async create() {
                throw Object.assign(new Error("Rate limit"), { status: 429 });
              },
            },
          }),
        }),
      generateFallback: async () => {
        fallbackCalls += 1;
        return "Groq fallback on 429 [Source 1].";
      },
    });

    assert.equal(answer, "Groq fallback on 429 [Source 1].");
    assert.equal(fallbackCalls, 1);
  });
});

test("3. Gemini 503: Groq fallback is attempted", async () => {
  await withEnv({ GEMINI_API_KEY: "gemini-key-sentinel" }, async () => {
    let fallbackCalls = 0;

    const answer = await generateWithFallback(SAMPLE_MESSAGES, {
      generatePrimary: (messages) =>
        generateGeminiAnswer(messages, {
          createClient: () => ({
            interactions: {
              async create() {
                throw Object.assign(new Error("Service unavailable"), {
                  status: 503,
                });
              },
            },
          }),
        }),
      generateFallback: async () => {
        fallbackCalls += 1;
        return "Groq fallback on 503 [Source 1].";
      },
    });

    assert.equal(answer, "Groq fallback on 503 [Source 1].");
    assert.equal(fallbackCalls, 1);
  });
});

test("4. Gemini timeout: Groq fallback is attempted", async () => {
  await withEnv({ GEMINI_API_KEY: "gemini-key-sentinel" }, async () => {
    let fallbackCalls = 0;

    const answer = await generateWithFallback(SAMPLE_MESSAGES, {
      generatePrimary: (messages) =>
        generateGeminiAnswer(messages, {
          createClient: () => ({
            interactions: {
              async create() {
                const err = new Error("Request timed out");
                err.name = "APIConnectionTimeoutError";
                throw err;
              },
            },
          }),
        }),
      generateFallback: async () => {
        fallbackCalls += 1;
        return "Groq fallback on timeout [Source 1].";
      },
    });

    assert.equal(answer, "Groq fallback on timeout [Source 1].");
    assert.equal(fallbackCalls, 1);
  });
});

test("5. Gemini 400: Groq is not called", async () => {
  await withEnv({ GEMINI_API_KEY: "gemini-key-sentinel" }, async () => {
    let fallbackCalls = 0;

    await assert.rejects(
      () =>
        generateWithFallback(SAMPLE_MESSAGES, {
          generatePrimary: (messages) =>
            generateGeminiAnswer(messages, {
              createClient: () => ({
                interactions: {
                  async create() {
                    throw Object.assign(new Error("Bad request"), { status: 400 });
                  },
                },
              }),
            }),
          generateFallback: async () => {
            fallbackCalls += 1;
            return "should not run";
          },
        }),
      (error) => error instanceof GeminiProviderError && error.code === "provider"
    );

    assert.equal(fallbackCalls, 0);
  });
});

test("6. Gemini authentication error (401/403): Groq is not called", async () => {
  await withEnv({ GEMINI_API_KEY: "gemini-key-sentinel" }, async () => {
    for (const status of [401, 403]) {
      let fallbackCalls = 0;

      await assert.rejects(
        () =>
          generateWithFallback(SAMPLE_MESSAGES, {
            generatePrimary: (messages) =>
              generateGeminiAnswer(messages, {
                createClient: () => ({
                  interactions: {
                    async create() {
                      throw Object.assign(new Error("Unauthorized"), { status });
                    },
                  },
                }),
              }),
            generateFallback: async () => {
              fallbackCalls += 1;
              return "should not run";
            },
          }),
        (error) => error instanceof GeminiProviderError && error.code === "provider"
      );

      assert.equal(fallbackCalls, 0);
    }
  });
});

test("7. Missing Groq configuration after eligible Gemini failure reports safe configuration error", async () => {
  await withEnv(
    { GEMINI_API_KEY: "gemini-key-sentinel", GROQ_API_KEY: "" },
    async () => {
      await assert.rejects(
        () =>
          generateWithFallback(SAMPLE_MESSAGES, {
            generatePrimary: async () => {
              throw new GeminiProviderError("rate_limit", {
                httpStatus: 429,
                fallbackEligible: true,
              });
            },
          }),
        (error) =>
          error instanceof LlmProviderError &&
          error.code === "configuration" &&
          error.provider === "groq"
      );
    }
  );
});

test("8. Both providers failing logs both failures and throws safe provider error", async () => {
  const errorLogs = [];
  const originalError = console.error;
  console.error = (...args) => errorLogs.push(args);

  try {
    await assert.rejects(
      () =>
        generateWithFallback(SAMPLE_MESSAGES, {
          generatePrimary: async () => {
            throw new GeminiProviderError("provider", {
              httpStatus: 503,
              fallbackEligible: true,
            });
          },
          generateFallback: async () => {
            throw new LlmProviderError("provider", "Groq request failed", {
              provider: "groq",
              httpStatus: 502,
            });
          },
        }),
      (error) =>
        error instanceof LlmProviderError &&
        error.code === "provider" &&
        error.provider === "groq"
    );
  } finally {
    console.error = originalError;
  }

  const combined = errorLogs.find(
    (entry) => entry[0] === "LLM generation failed across all providers"
  );
  assert.ok(combined);
  assert.equal(combined[1].providerAttempted, "gemini");
  assert.equal(combined[1].fallbackProvider, "groq");
  assert.equal(combined[1].fallbackAttempted, true);
  assert.equal(combined[1].primaryFailureCategory, "provider");
  assert.equal(combined[1].primaryHttpStatus, 503);
  assert.equal(combined[1].fallbackFailureCategory, "provider");
  assert.equal(combined[1].fallbackHttpStatus, 502);
  assert.equal(typeof combined[1].durationMs, "number");
});

test("9. Groq success returns generated answer with expected endpoint, model, timeout, and no secret logs", async () => {
  const infoLogs = [];
  const warnLogs = [];
  const originalInfo = console.info;
  const originalWarn = console.warn;
  console.info = (...args) => infoLogs.push(args);
  console.warn = (...args) => warnLogs.push(args);

  try {
    await withEnv(
      { GROQ_API_KEY: "groq-secret-sentinel", GROQ_MODEL: "" },
      async () => {
        let capturedUrl;
        let capturedInit;

        const answer = await generateWithFallback(SAMPLE_MESSAGES, {
          generatePrimary: async () => {
            throw new GeminiProviderError("rate_limit", {
              httpStatus: 429,
              fallbackEligible: true,
            });
          },
          generateFallback: (messages) =>
            generateGroqAnswer(messages, {
              fetchFn: async (url, init) => {
                capturedUrl = url;
                capturedInit = init;
                return new Response(
                  JSON.stringify({
                    choices: [{ message: { content: "Groq answer [Source 1]." } }],
                  }),
                  { status: 200, headers: { "Content-Type": "application/json" } }
                );
              },
            }),
        });

        assert.equal(answer, "Groq answer [Source 1].");
        assert.equal(capturedUrl, GROQ_CHAT_COMPLETIONS_ENDPOINT);
        assert.equal(capturedInit.method, "POST");
        assert.ok(capturedInit.signal instanceof AbortSignal);
        assert.ok(GROQ_REQUEST_TIMEOUT_MS > 0 && Number.isFinite(GROQ_REQUEST_TIMEOUT_MS));
        const body = JSON.parse(capturedInit.body);
        assert.equal(body.model, DEFAULT_GROQ_MODEL);
        assert.deepEqual(body.messages, SAMPLE_MESSAGES);
      }
    );
  } finally {
    console.info = originalInfo;
    console.warn = originalWarn;
  }

  assert.equal(infoLogs.length, 0);
  assert.equal(warnLogs.length, 1);
  assert.equal(warnLogs[0][1].providerAttempted, "gemini");
  assert.equal(warnLogs[0][1].providerUsed, "groq");
  assert.equal(warnLogs[0][1].fallbackUsed, true);
  assert.equal(warnLogs[0][1].primaryHttpStatus, 429);

  const serialized = JSON.stringify(warnLogs);
  assert.ok(!serialized.includes("groq-secret-sentinel"));
  assert.ok(!serialized.includes("secret-system-prompt-sentinel"));
  assert.ok(!serialized.includes("secret-user-prompt-sentinel"));
  assert.ok(!serialized.includes("Groq answer"));
});

test("10. Citation validation still rejects invalid citations from Groq", async () => {
  const citations = [
    {
      index: 1,
      filePath: "src/math.ts",
      startLine: 1,
      endLine: 1,
      symbolName: "add",
      symbolType: "function",
      score: 0.9,
    },
  ];

  const result = await answerFromContext(
    {
      query: "How does add work?",
      repositoryId: "repo-1",
      context: "[Source 1]\nexport function add() {}\n[End Source 1]",
      sources: citations,
    },
    () => SAMPLE_MESSAGES,
    (messages) =>
      generateWithFallback(messages, {
        generatePrimary: async () => {
          throw new GeminiProviderError("provider", {
            httpStatus: 503,
            fallbackEligible: true,
          });
        },
        generateFallback: async () => "Fabricated claim [Source 99].",
      })
  );

  assert.equal(
    result.answer,
    "I couldn't find relevant repository evidence to answer this question."
  );
  assert.deepEqual(result.sources, citations);
});

test("11. No duplicate or additional application-level Gemini retry loop", async () => {
  let primaryCalls = 0;

  await assert.rejects(() =>
    generateWithFallback(SAMPLE_MESSAGES, {
      generatePrimary: async () => {
        primaryCalls += 1;
        throw new GeminiProviderError("provider", {
          httpStatus: 503,
          fallbackEligible: true,
        });
      },
      generateFallback: async () => {
        throw new LlmProviderError("provider", "Groq failed", {
          provider: "groq",
        });
      },
    })
  );

  assert.equal(primaryCalls, 1);
});

test("12. Groq AbortSignal.timeout() failures are classified as provider timeouts without leaking raw messages", async () => {
  const errorLogs = [];
  const originalError = console.error;
  console.error = (...args) => errorLogs.push(args);

  try {
    await withEnv({ GROQ_API_KEY: "groq-secret-sentinel" }, async () => {
      await assert.rejects(
        () =>
          generateGroqAnswer(SAMPLE_MESSAGES, {
            fetchFn: async () => {
              throw new DOMException(
                "raw-timeout-detail groq-secret-sentinel",
                "TimeoutError"
              );
            },
          }),
        (error) =>
          error instanceof LlmProviderError &&
          error.code === "provider" &&
          error.provider === "groq"
      );
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(errorLogs.length, 1);
  assert.equal(errorLogs[0][1].failureType, "timeout");
  assert.equal(errorLogs[0][1].category, "provider");
  assert.equal(errorLogs[0][1].errorName, "TimeoutError");
  const serialized = JSON.stringify(errorLogs);
  assert.ok(!serialized.includes("raw-timeout-detail"));
  assert.ok(!serialized.includes("groq-secret-sentinel"));
});

test("13. Groq distinguishes connection failures from HTTP failures in safe diagnostics", async () => {
  const errorLogs = [];
  const originalError = console.error;
  console.error = (...args) => errorLogs.push(args);

  try {
    await withEnv({ GROQ_API_KEY: "groq-secret-sentinel" }, async () => {
      await assert.rejects(
        () =>
          generateGroqAnswer(SAMPLE_MESSAGES, {
            fetchFn: async () => {
              throw Object.assign(new TypeError("fetch failed"), {
                cause: { code: "ECONNRESET" },
              });
            },
          }),
        (error) => error instanceof LlmProviderError && error.code === "provider"
      );

      await assert.rejects(
        () =>
          generateGroqAnswer(SAMPLE_MESSAGES, {
            fetchFn: async () => new Response("bad gateway", { status: 502 }),
          }),
        (error) =>
          error instanceof LlmProviderError &&
          error.code === "provider" &&
          error.httpStatus === 502
      );
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(errorLogs.length, 2);
  assert.equal(errorLogs[0][1].failureType, "connection");
  assert.equal(errorLogs[0][1].httpStatus, undefined);
  assert.equal(errorLogs[1][1].failureType, "http");
  assert.equal(errorLogs[1][1].httpStatus, 502);
});

test("14. Groq handles malformed JSON and unexpected response structures safely", async () => {
  const errorLogs = [];
  const originalError = console.error;
  console.error = (...args) => errorLogs.push(args);

  try {
    await withEnv({ GROQ_API_KEY: "groq-secret-sentinel" }, async () => {
      await assert.rejects(
        () =>
          generateGroqAnswer(SAMPLE_MESSAGES, {
            fetchFn: async () =>
              new Response("<html>not json</html>", { status: 200 }),
          }),
        (error) => error instanceof LlmProviderError && error.code === "provider"
      );

      await assert.rejects(
        () =>
          generateGroqAnswer(SAMPLE_MESSAGES, {
            fetchFn: async () =>
              new Response(JSON.stringify({ choices: [] }), { status: 200 }),
          }),
        (error) => error instanceof LlmProviderError && error.code === "provider"
      );

      await assert.rejects(
        () =>
          generateGroqAnswer(SAMPLE_MESSAGES, {
            fetchFn: async () =>
              new Response(
                JSON.stringify({ choices: [{ message: { content: "   " } }] }),
                { status: 200 }
              ),
          }),
        (error) =>
          error instanceof LlmProviderError && error.code === "empty_response"
      );
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(errorLogs.length, 3);
  assert.equal(errorLogs[0][1].failureType, "invalid_response");
  assert.equal(errorLogs[1][1].failureType, "invalid_response");
  assert.equal(errorLogs[2][1].failureType, "empty_response");
});
