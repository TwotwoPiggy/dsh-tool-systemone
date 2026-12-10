# System One decisions

Adds one tool, `systemone_judge`, that sends a set of typed questions about a piece of
evidence to Intern's structured-decision model and returns a calibrated probability for
each one. The model does not generate text, so this is a complement to the chat models,
not a replacement for them.

## No pi-ai dependency

pi-ai ships a working System One implementation (`typesafe-system-one`, plus its shared
`classifySystemOne` helper), and this plugin was checked against it to confirm the wire
format. **The plugin does not use it, or any other third-party package.** Its only imports
are the Node built-ins `node:fs` and `node:path`; the request, the `bool` → `noul`
translation, and the answer normalization are all implemented here.

The distinction matters because the two routes are not interchangeable:

| | pi-ai LLM provider | this tool plugin |
|---|---|---|
| Extension point | `ctx.llm.stream()` | `ctx.tools.register()` |
| Sends the request | pi-ai SDK | the plugin's own `fetch` |
| Uses pi-ai | yes | **no** |
| Selectable as a chat model | yes | no |

Even though pi-ai can speak the protocol, DSH's adapter never exposes it: the `PROTOCOLS`
table in `dsh-llm-pi-ai/src/provider.ts` lists only `openai-completions`,
`openai-responses`, `anthropic-messages`, and `google-generative-ai`. The capability exists
in the library but is not wired to the seam, so a provider route cannot reach System One.

## Why a tool and not a model provider

The System One route (`POST /v1/systemone`) accepts no `stream` field, has no
maximum-output concept, and returns per-question answer distributions rather than a
message. It therefore cannot be selected as a chat model; reaching it through the tool
registry is what makes it usable inside a session. Routing it through the LLM seam would
also require editing DSH's installed sources, which an upgrade overwrites.

## Configuration

The row's `config` is validated by an exported `Config` schema, so an unknown field name
is reported at activation instead of being silently ignored. Every field is optional; an
empty row is a working Intern TokenPlan route.

| Field | Default | Meaning |
|---|---|---|
| `preset` | `intern-tokenplan` | Named gateway that fills any field left unset. |
| `baseURL` | from preset | Endpoint base; the plugin appends `/systemone`. |
| `model` | from preset | Decision model id, which must support System One on that gateway. |
| `apiKeyEnv` | from preset | Credential name: environment variable first, then the store. |
| `timeoutMs` | `60000` | Per-request deadline. |

An explicitly set field always beats the preset, so a preset can be used as a baseline and
one value overridden. Presets:

| Preset | Endpoint | Model |
|---|---|---|
| `intern-tokenplan` | `https://discovery-api.intern-ai.org.cn/v1` | `intern-decision-4b` |
| `system-one-dev` | `https://system-one.dev/v1` | `jev` |
| `local-lmdeploy` | `http://127.0.0.1:23333/v1` | `intern-decision-4b` |

Switch gateways by changing `preset` on the `tool-systemone` row in the profile's
`cordis.patch.yml`:

```yaml
- id: tool-systemone
  name: 'dsh-tool-systemone'
  config:
    preset: system-one-dev
    apiKeyEnv: SYSTEMONE_API_KEY
```

The key is resolved per call by `resolveApiKey()`, with exactly two sources and no caching:

1. `process.env[apiKeyEnv]`, when set and non-empty;
2. otherwise the `refs:` block of `~/.dsh/.credentials.yaml`.

`apiKeyEnv` defaults per preset: `DISCOVERY_API_KEY` (intern-tokenplan),
`SYSTEMONE_API_KEY` (system-one-dev), `LOCAL_DECISION_API_KEY` (local-lmdeploy).

**Only the top-level `refs:` block is read.** The same file also holds a `records:` section of
encrypted entries (`kind` / `payload` / `secret` / `id` / `token`), which the plugin ignores
entirely — a key that exists only under `records:` is treated as absent and the call fails with
`no API key found`. Add a matching `refs:` entry in that case.

Parsing is line-based rather than a YAML load: it matches `^\s+KEY:\s*value$` inside the
indented block and stops at the first non-indented line. Consequences: a YAML list form
(`- KEY: value`) is not recognized, surrounding quotes are stripped from the value, and an
unreadable or missing file is treated as "no key" rather than an error.

The plugin never persists, copies, or logs the secret, so rotating the key only requires
updating the environment variable or the credential store.

### Dependencies

The plugin imports `@deepseek-ai/schemastery` for its `Config`, which is not resolvable from
a profile-installed plugin on its own: `plugin_manager` links the package directory rather
than installing it, so a `link:` dependency never installs its own dependencies. Run a normal
install inside the plugin directory instead:

```powershell
npm install    # writes package-lock.json (committed) and node_modules/ (ignored)
```

Node resolves imports by walking up from the importer, so the plugin's own `node_modules/`
satisfies the import without the profile knowing anything about it. `package-lock.json` is
committed to pin the tree; `node_modules/` is not. Skipping the install fails activation with
`ERR_MODULE_NOT_FOUND`.

## Asking questions

`state` is the evidence every question refers to. `questions` is keyed by id and each
value names one of three types. `criteria` is **required for all three**, and the endpoint
rejects the wrong shape rather than coercing it:

- `bool` — returns the probability that the statement holds. `criteria` must be an object
  with exactly the keys `true` and `false`. Sent on the wire as `noul`.
- `choice` — `criteria` is an ordered object of option name to description; the answer
  carries the selected option, every option's probability, and `confidence`. An array is
  rejected.
- `score` — `criteria` is an ordered array of level descriptions (values 0, 1, 2, …); the
  answer carries the probability-weighted level, the per-level probabilities, `confidence`,
  and a `legend` mapping level to description. An object is rejected.

A request carries between 1 and 16 questions. Asking several questions about one `state`
costs less than calling repeatedly, because billing counts input tokens only.

## Switching models and gateways

The tool speaks the TypeSafe System One wire format, which several gateways serve, so the
model is a configuration value rather than a fixed choice. What each gateway offers is a
separate question:

- **Intern TokenPlan** advertises exactly one decision model, `intern-decision-4b`. Asking it
  for `jev`, `clef-flash`, `decider`, or any other name fails with
  `model is not supported by TokenPlan`; asking it for a chat model such as
  `Sage-S2.1-Flash` fails with `does not support systemone protocol`. Being able to chat with
  a model does not mean it can make decisions.
- **`intern-decision-4b` is Jev-compatible, not Jev.** Its catalogue entry reads
  "Jev/TypeSafe-Compatible", meaning it follows the protocol; it is not the commercial model.
  Commercial Jev and its siblings live on the hosted System One service, which needs its own
  key.
- **Self-hosted Intern-Decision** (LMDeploy) exposes the same `POST /v1/systemone`, so it
  works with `local-lmdeploy` unchanged.

When a model id is rejected, the tool queries the gateway's `/v1/models` and names the
decision models that are actually available there, so a wrong id explains itself instead of
surfacing a bare 404. This is best-effort: if the listing is unreadable, the original error
is rethrown unchanged.

## Limits

Answers are probabilities, not verdicts: read `confidence` before acting on a close call.
Note that `bool` answers carry no `confidence` — the endpoint returns only the probability,
so a threshold must be chosen by the caller. The endpoint rejects `stream`, and billing
counts input tokens only.
