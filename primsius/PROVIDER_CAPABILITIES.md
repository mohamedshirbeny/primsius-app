# Provider API capabilities, model catalogs, and tool-call integration

Primsius connects to developer APIs only. Product names such as ChatGPT, Claude, and Gemini may also refer to consumer apps; this implementation does not claim consumer-app integration.

## Native tool-call support

When the MCP server catalog contains tools that are enabled, configured, and authorized for the requested access level, Primsius passes up to 64 of those tools to the selected provider using its native tool/function format. All six configured provider adapters advertise native tool-call support. Primsius assigns short per-request function names, then resolves a returned name only against the same enabled catalog snapshot exposed to that provider turn. Provider output is untrusted: only one tool call is accepted at a time, its arguments must be a bounded JSON object, and the MCP registry rechecks the connector, permission, availability, and tool-specific argument validator before issuing a review.

Accepted calls become the existing pending review card; model output never executes a connector. A read requires the user's separate execution click. A write requires the explicit review-card action, which creates a one-use server approval bound to the exact connector, tool, and normalized arguments. The result is returned to the provider only after the user authorizes execution. Tools remain unavailable in project-scoped chats, and the existing three-call conversation limit still applies. Primsius's built-in local tools continue to use their constrained JSON envelope and their existing approval path.

The MCP catalog currently exposes tool validators rather than formal argument schemas, so the provider receives a generic JSON-object parameter schema. The MCP tool's server-side validator is authoritative and may reject generated arguments. While MCP tools are offered, streamed text is buffered until the response is classified; ordinary no-tool turns continue to stream incrementally. A provider that returns an unknown function name, malformed arguments, or multiple calls in one response is rejected without creating a review.

## Provider-by-provider behavior

| Developer API and configured default | Native request/response format used | Primsius integration notes and limitations |
|---|---|---|
| Google Gemini API · `gemini-4-hydrogen` | `functionDeclarations`; parses `functionCall` parts from GenerateContent responses and SSE frames | MCP tools use a generic object schema because the catalog does not supply argument schemas. Request uses Gemini GenerateContent / `streamGenerateContent`; model and account availability can vary. |
| OpenAI API · `gpt-5.4-mini` | Chat Completions `tools` function definitions; parses `message.tool_calls` and streamed tool-call deltas | This adapter uses Chat Completions, not the separate Responses API. Tool names and JSON argument fragments are normalized before catalog validation. |
| Anthropic Claude API · `claude-sonnet-5-5` | Messages API `tools` with `input_schema`; parses `tool_use` blocks and streamed input-JSON deltas | Generic object input schema is supplied for MCP tools; the MCP validator remains authoritative. Uses Messages API authentication and version headers. |
| Groq API · `llama-3.3-70b-versatile` | OpenAI-compatible Chat Completions function tools; parses `tool_calls` and SSE deltas | Configured default is text-only. Primsius does not combine Groq Structured Outputs with MCP tool calls; Groq documents restrictions on combining Structured Outputs with streaming or tool use. JSON Object output mode is separate from this tool flow. |
| DeepSeek API · `deepseek-flash` | OpenAI-compatible Chat Completions function tools; parses `tool_calls` and SSE deltas | Uses generic JSON-object tool parameters and server-side validation. The adapter's separate structured-response mode is JSON Object rather than arbitrary strict JSON Schema. |
| Z.AI / Zhipu GLM API · `glm-5.4` | OpenAI-compatible Chat Completions function tools; parses `tool_calls` and SSE deltas | Uses generic JSON-object tool parameters and server-side validation. Its separate structured-response mode is JSON mode; strict arbitrary response-schema enforcement is not claimed. |

| API and configured default | Text | Image input | Streaming | Structured-output mode |
|---|---|---|---|---|
| Gemini · `gemini-4-hydrogen` | Yes | Yes | Yes | JSON Schema-constrained output, within provider-supported subset |
| OpenAI · `gpt-5.4-mini` | Yes; Chat Completions | Yes | Yes | JSON Schema and JSON Object modes |
| Anthropic · `claude-sonnet-5-5` | Yes; Messages API | Yes; base64 image blocks | Yes | JSON Schema output via `output_config.format` |
| Groq · `llama-3.3-70b-versatile` | Yes; Chat Completions | No, for this configured default | Yes | JSON Object is documented, but Primsius rejects it in this streamed chat route and with tools |
| DeepSeek · `deepseek-flash` | Yes; Chat Completions | Yes | Yes | JSON Object mode; arbitrary strict response schema not verified |
| Z.AI / GLM · `glm-5.4` | Yes; Chat Completions | Yes | Yes | JSON mode; arbitrary strict response schema not verified |

The table describes provider/API support and this adapter's mapping, not a guarantee that every capability is available to every account, model revision, or region. The exact model must be available to the user's provider account. Primsius includes no API keys, performs no live provider calls in tests, and does not verify live availability, pricing, quotas, or model retirement. Provider-generated tool output is never treated as authority to execute an operation.

## Official API documentation

- **Gemini API:** [API reference](https://ai.google.dev/api), [Generate content](https://ai.google.dev/api/generate-content?hl=en), [Text generation](https://ai.google.dev/gemini-api/docs/text-generation), [Function calling](https://ai.google.dev/gemini-api/docs/function-calling), [Structured outputs](https://ai.google.dev/gemini-api/docs/structured-output).
- **OpenAI API:** [API overview](https://developers.openai.com/api/reference/overview/), [Chat Completions create reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/), [Images and vision](https://developers.openai.com/api/docs/guides/images-vision), [Function calling](https://developers.openai.com/api/docs/guides/function-calling?api-mode=responses), [Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses).
- **Anthropic Claude API:** [API overview](https://platform.claude.com/docs/en/api/overview), [Create a Message](https://platform.claude.com/docs/en/api/messages/create), [Vision and image input](https://platform.claude.com/docs/en/build-with-claude/working-with-messages), [Streaming messages](https://platform.claude.com/docs/en/build-with-claude/streaming), [Tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview), [Structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs).
- **Groq API:** [API reference](https://console.groq.com/docs/api-reference), [Text generation](https://console.groq.com/docs/text-chat), [Images and vision](https://console.groq.com/docs/vision), [Tool use](https://console.groq.com/docs/tool-use/overview), [Structured outputs](https://console.groq.com/docs/structured-outputs).
- **DeepSeek API:** [First API call](https://api-docs.deepseek.com/), [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/), [Vision](https://api-docs.deepseek.com/guides/vision/), [Tool calls](https://api-docs.deepseek.com/guides/tool_calls/), [JSON output](https://api-docs.deepseek.com/guides/json_mode/).
- **Z.AI / GLM API:** [Chat Completion API](https://docs.z.ai/api-reference/llm/chat-completion), [GLM-5.4](https://docs.z.ai/guides/llm/glm-5.4), [Streaming](https://docs.z.ai/guides/capabilities/streaming), [Function calling](https://docs.z.ai/guides/capabilities/function-calling), [Structured output](https://docs.z.ai/guides/capabilities/struct-output).

## Model catalogs and capability-aware selection in Primsius 2.3.0

Five providers have documented model-list endpoints that Primsius can query from the server: [Gemini Models](https://ai.google.dev/api/models), [OpenAI Models list](https://developers.openai.com/api/reference/resources/models/methods/list), [Anthropic Models list](https://platform.claude.com/docs/en/api/models/list), [Groq models](https://console.groq.com/docs/models), and [DeepSeek List Models](https://api-docs.deepseek.com/api/list-models.md). The reviewed [Z.AI API introduction](https://docs.z.ai/api-reference/introduction) and [official OpenAPI document](https://docs.z.ai/openapi.json) do not document a model-list operation, so GLM uses its bundled static list.

Catalog refresh is manual and server-side only. It runs only after a same-origin refresh request and only when that provider's API key is configured in the server environment; opening the app or reading provider status makes no provider request. Successful results are held in process memory for 30 minutes. A failed refresh does not overwrite the prior result; after that result expires, status returns to the bundled static list. The cache is neither persisted to disk nor shared between server processes.

Catalog discovery is deliberately not a capability allowlist. Only model IDs with a locally reviewed capability record can be selected or sent in a request; other IDs may be shown as discovered but are disabled until their capabilities are recorded. Currently the bundled registry contains one default model per provider, so the dynamic endpoints help verify presence and expose selected capability fields, but do not make arbitrary newly listed models selectable. If a successful catalog response contains no registered model, the picker has no verified option for that provider until its local registry is updated.

Most capability flags come from the bundled per-model record. Where the official list exposes relevant data, the integration can refine specific fields: Gemini temperature metadata, Anthropic image-input and structured-output support, and DeepSeek image-input modalities. The other provider/model fields remain locally reviewed records; a catalog listing alone is not treated as proof of capabilities or account entitlement. API keys are used only in server-side request headers and are never returned in catalog or status responses.

## Documented default models

Primsius bundles one documented default model and capability record per provider. The model picker and request validator accept only IDs with a capability record, rather than arbitrary model strings. Dynamic listings help discover current IDs but do not establish capability support or guarantee account access; provider catalogs and availability change over time.

| Provider | Configured default | Evidence and model-specific notes |
|---|---|---|
| Gemini | `gemini-4-hydrogen` | Google's model page lists text, image, video, audio, and document input, plus function calling and structured outputs. [Model page](https://aistudio.google.com/docs/models/gemini-4-hydrogen); [Gemini API model listing](https://aistudio.google.com/api-reference/models/list-models). |
| OpenAI | `gpt-5.4-mini` | Official model page lists image input, Chat Completions, streaming, function calling, and structured outputs. Chat Completions prefers `max_completion_tokens`; `max_tokens` is deprecated. [Model page](https://developers.openai.com/api/docs/models/gpt-5.4-mini); [Chat Completions create reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/). |
| Anthropic | `claude-sonnet-5-5` | Anthropic's model overview lists this Claude API ID and says current models support text/image input and tool use; Messages streaming and structured output are separate API features. [Model overview](https://platform.claude.com/docs/en/about-claude/models/overview); [Models API](https://platform.claude.com/docs/en/api/models/list). |
| Groq | `llama-3.3-70b-versatile` | Groq lists this production model and documents tool calls and JSON mode. It is not listed among strict JSON Schema Structured Output models; JSON Object mode is used instead. The configured default is text-only. [Supported models](https://console.groq.com/docs/models); [tool use](https://console.groq.com/docs/tool-use/overview); [structured outputs](https://console.groq.com/docs/structured-outputs). |
| DeepSeek | `deepseek-flash` | The official model table names `deepseek-flash`, lists vision, tool calls, and JSON output; the model listing endpoint provides current IDs and input modalities. [Models & pricing](https://api-docs.deepseek.com/quick_start/pricing/); [List models](https://api-docs.deepseek.com/api/list-models/). |
| Z.AI / GLM | `glm-5.4` | The official GLM-5.4 page identifies the model and documents image inputs, streaming, function calling, and JSON structured output. [GLM-5.4](https://docs.z.ai/guides/llm/glm-5.4); [Chat Completion API](https://docs.z.ai/api-reference/llm/chat-completion). |

Credentials remain server-side. Browser status includes provider name, model IDs, capability flags, and whether a credential is configured—never its value.


## Capability-aware task recommendations in Primsius 2.4.0

Provider settings include three user-selected task filters: image input, native tool calls, and structured JSON output. Candidate models must be present in the current provider model list and have a bundled per-model capability record; catalog discovery and capability fields supplied for an unregistered ID do not make that ID recommendable. The recommender also requires streaming support because Primsius's chat path uses SSE. It calculates choices locally from provider status and the reviewed registry; it does not infer a task from conversation text, rank model quality or price, make provider calls, or change the active provider.

- **Image input:** requires `imageInput: true`; Groq's configured default is excluded. Image data is only sent when the user later sends a message containing the image.
- **Native tool calls:** requires `nativeToolCalls: true`. All six reviewed defaults currently match, but tools still have to be enabled and authorized. Primsius still presents tool review and requires the existing user action before execution.
- **Structured output:** displays the recorded mode explicitly: Gemini, OpenAI, and Anthropic defaults have `json_schema`; DeepSeek and GLM defaults have `json_object`, which is not represented as strict schema validation. Groq is shown as excluded in this streamed chat route because its reviewed record disallows combining structured output with streaming. See the provider-specific limitations in the [capability table](#provider-by-provider-behavior).

Each option explains why it matches and whether its provider key is configured on the server. Choosing an option changes only the unsaved settings draft; the existing Save action is required to make it active. Recommendation display or selection does not submit chat text, images, or tool results. The recommender does not itself activate structured-output mode or alter request formatting. The reviewed capability records remain API/model integration claims, not confirmation of account, region, quota, or live model availability.

Mock tests cover capability matching for each task type, JSON Schema versus JSON Object labels, exclusion of Groq's incompatible streaming combination, omission of unregistered models even when status data falsely supplies capabilities, and the absence of automatic selection or provider requests.

## Structured response formats in Primsius 2.5.0

The chat settings now let the user explicitly select plain text, JSON Schema, or JSON Object when the selected model's reviewed capability record permits that mode. Each chat request carries the selected mode; JSON Schema requests also carry the user's schema. A model or provider change never silently rewrites the saved mode. If a saved choice is not compatible with the selected model or the current streamed/tools path, the UI explains the conflict and sends no chat request until the user changes the choice.

| Provider/model record | Explicit chat modes | Request mapping and constraints |
|---|---|---|
| Gemini · `gemini-4-hydrogen` | JSON Schema | GenerateContent `responseMimeType: application/json` plus `responseJsonSchema`; JSON Object is not enabled by this record. |
| OpenAI · `gpt-5.4-mini` | JSON Schema, JSON Object | Chat Completions `response_format` with `json_schema` or `json_object`. |
| Anthropic · `claude-sonnet-5-5` | JSON Schema, subject to catalog capability | Messages `output_config.format`; a catalog response explicitly declaring no structured-output support removes the mode. |
| Groq · `llama-3.3-70b-versatile` | JSON Object documented; rejected by this chat route | Groq restricts structured output with streaming and tools. Primsius chat currently streams, so the request is rejected before calling Groq rather than switching format or provider. |
| DeepSeek · `deepseek-flash` | JSON Object | Chat Completions `response_format: { type: "json_object" }`; arbitrary strict response-schema enforcement is not claimed. |
| Z.AI / GLM · `glm-5.4` | JSON Object | Chat Completions `response_format: { type: "json_object" }`; arbitrary strict response-schema enforcement is not claimed. |

JSON Schema input must be valid JSON with a root `type: "object"` and be no larger than 16,384 characters. Primsius supports only `type`, `properties`, `required`, boolean `additionalProperties`, `items`, `enum`, `const`, `minimum`, `maximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `minProperties`, and `maxProperties`. Each schema node needs one explicit type from `object`, `array`, `string`, `number`, `integer`, `boolean`, or `null`; unknown or unsupported keywords (including `pattern`, `format`, `$ref`, and composition keywords) are rejected clearly before sending a request. Schema depth is limited to 12 levels and 256 nodes.

After receiving a structured reply, Primsius parses the exact provider text without trimming, coercing, or reformatting it. JSON Schema mode validates the parsed object against the supported subset. JSON Object mode checks JSON syntax and an object root, but has no schema to apply. Local response validation is bounded to 65,536 characters, depth 32, and 10,000 visited nodes; at most 20 issues are listed. A failed check is surfaced in the chat alongside the unchanged provider response. This is not full JSON Schema compliance or a guarantee that every provider accepts every subset keyword; provider behavior and account/model support still apply.

The selected mode and schema are saved in browser-local settings and backup format v9; they are not part of cross-device chat/project synchronization. A reviewed MCP request and its continuation retain the same mode and schema. Mock-only tests exercise provider request shapes, supported schema validation, rejected keywords, invalid modes/model IDs, exact response preservation, streaming/tool restrictions, UI persistence, MCP continuation, and server failure reporting; tests do not use API keys or make live provider calls.


## Provider-backed project-team proposals in Primsius 2.7.0

Project-team proposals use the explicitly selected provider and model through the existing server-side adapter. The user first submits the selected project goal and selected file contents to the local Primsius server to prepare a preview. The UI shows the provider, model, goal, selected file names, and full selected contents; only a separate confirmation submits the one-use review token and starts the provider request. The token is bound to the exact validated request, expires after five minutes, and is consumed once. The review store is process memory, holds at most 24 pending reviews, and contains only the selected context. Project task records are also in server memory and are bounded to 12 tasks.

The provider payload contains the goal, selected file contents, and role scopes. It excludes project name and ID, general memory, project memory, notes, context files, chats, and every unselected source file. Input file paths are restricted to `index.html`, `styles.css`, `app.js`, and `database.json`; selected file content plus the goal is capped at 60,000 characters. The prompt treats file contents as untrusted data, requests JSON only, and supplies no tools or execution facility. The request is non-streaming, with an 8192-token output request and a 90-second timeout. The provider response body is capped at 4 MiB while it is read, before JSON parsing; responses over 512,000 characters, invalid JSON, unexpected tools, unrequested roles, paths outside the selection, role/path violations, malformed diffs, or stale `before` content are rejected.

| Team role | Editable selected paths |
|---|---|
| Frontend | `index.html`, `styles.css` |
| Backend and data | `database.json` |
| Tests | `app.js` |

The adapter uses JSON Schema when the selected model capability record permits it; otherwise it uses that model's supported JSON Object mode. If the provider key is absent, the selected model is not in that provider's current verified model list, or neither structured mode is supported, the flow fails before any provider request. It never switches provider, model, or output format silently. This is a single provider request returning all requested roles, not separately isolated provider calls per specialist; the local server enforces the role/file ownership and validates every full-file diff.

The result is review-only. It does not write project files or apply code. The existing separate apply action still shows exact diffs and requires user confirmation; it creates a rollback checkpoint, applies only matching before-images, reruns project checks, and supports rollback under the existing safeguards. Preparing the preview sends selected context to the local Primsius server; confirming the second step sends that same selected context to the chosen external provider. Provider output is untrusted and does not have authority to execute tools or operations.

All project-team tests use mocked provider adapters and local HTTP requests; they do not read API credentials or make live provider calls. Provider and model availability, account entitlement, and provider adherence to structured output are not verified live by this flow.
