/**
 * `systemone_judge` — structured decision calls over the TypeSafe System One
 * wire protocol (`POST {baseURL}/systemone`).
 *
 * DSH's LLM seam exposes generation protocols only (openai-completions,
 * openai-responses, anthropic-messages, google-generative-ai), so this protocol
 * reaches the model through the tool registry instead. The model never generates
 * text: one call returns a calibrated probability per question.
 *
 * The route is fully configurable — endpoint, protocol model, credential name,
 * and timeout — so the same tool serves any gateway that speaks the protocol
 * (Intern TokenPlan, self-hosted Intern-Decision, or a commercial System One
 * deployment). Only `schemastery` is imported, for the exported `Config`.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import z from '@deepseek-ai/schemastery'

export const name = 'tool-systemone'
export const inject = ['tools']

/** Default endpoint: the TokenPlan decision route documented for Intern InkStone. */
const DEFAULT_BASE_URL = 'https://discovery-api.intern-ai.org.cn/v1'

/** Settings namespace and HTTP API prefix for the web configuration panel. */
const SETTINGS_NS = 'tool-systemone'
const API_PREFIX = '/api/dsh-systemone'
const MAX_BODY_BYTES = 64 * 1024

/** System One accepts 1–16 questions per request. */
const MAX_QUESTIONS = 16

/** Wire-level question types. The public surface speaks `bool`; the wire speaks `noul`. */
const WIRE_TYPES = new Set(['noul', 'choice', 'score'])

/**
 * Known gateways, so a route can be switched by name instead of by editing the
 * endpoint and model by hand. `model` stays authoritative: a preset only fills
 * fields the row leaves unset.
 */
export const PRESETS = {
  'intern-tokenplan': {
    baseURL: 'https://discovery-api.intern-ai.org.cn/v1',
    model: 'intern-decision-4b',
    apiKeyEnv: 'DISCOVERY_API_KEY',
  },
  'system-one-dev': {
    baseURL: 'https://system-one.dev/v1',
    model: 'jev',
    apiKeyEnv: 'SYSTEMONE_API_KEY',
  },
  'local-lmdeploy': {
    baseURL: 'http://127.0.0.1:23333/v1',
    model: 'intern-decision-4b',
    apiKeyEnv: 'LOCAL_DECISION_API_KEY',
  },
}

/**
 * Plugin configuration. Every field is optional, so an empty row is a working
 * Intern TokenPlan route.
 */
export const Config = z.object({
  preset: z.union(Object.keys(PRESETS)).volatile()
    .description('Known gateway to fill unset endpoint, model, and credential fields.'),
  apiKeyEnv: z.string().volatile()
    .description('Credential name: an environment variable, else a `refs:` entry in the DSH credential store.'),
  baseURL: z.string().volatile()
    .description('Endpoint base; the plugin appends `/systemone`.'),
  model: z.string().volatile()
    .description('Decision model id, which must support the System One protocol on that gateway.'),
  timeoutMs: z.natural().volatile()
    .description('Per-request deadline in milliseconds.'),
})

/**
 * Translate one model-supplied question into its wire form.
 *
 * The endpoint validates `criteria` strictly, and the three types disagree on its
 * shape: `noul` requires an object with exactly `true`/`false` keys, `choice`
 * requires an object of option name to description, and `score` requires an array
 * of level descriptions. A mismatch is rejected rather than coerced.
 * @param id - question key, echoed back in the response.
 * @param question - the declared question.
 * @returns the question object the endpoint expects.
 */
function toWireQuestion(id, question) {
  if (typeof question !== 'object' || question === null || Array.isArray(question)) {
    throw new Error(`question "${id}" must be an object`)
  }
  const type = question.type === 'bool' ? 'noul' : question.type
  if (!WIRE_TYPES.has(type)) {
    throw new Error(`question "${id}" has unsupported type "${question.type}"; use bool, choice, or score`)
  }
  if (typeof question.instructions !== 'string' || question.instructions.trim().length === 0) {
    throw new Error(`question "${id}" requires a non-empty instructions string`)
  }
  const criteria = question.criteria
  if (type === 'noul') {
    if (criteria === undefined) {
      throw new Error(
        `question "${id}" of type bool requires criteria describing the two outcomes, `
        + 'for example { "true": "…", "false": "…" }',
      )
    }
    if (!isPlainObject(criteria)) {
      throw new Error(`question "${id}" of type bool requires criteria to be an object with true/false keys`)
    }
    const keys = Object.keys(criteria)
    if (!keys.includes('true') || !keys.includes('false') || keys.length !== 2) {
      throw new Error(`question "${id}" of type bool requires criteria to have exactly the keys true and false`)
    }
    return { type, instructions: question.instructions, criteria }
  }
  if (type === 'choice') {
    if (!isPlainObject(criteria)) {
      throw new Error(`question "${id}" of type choice requires criteria to be an object of option name to description`)
    }
    if (Object.keys(criteria).length === 0) {
      throw new Error(`question "${id}" of type choice requires at least one option`)
    }
    return { type, instructions: question.instructions, criteria }
  }
  if (!Array.isArray(criteria) || criteria.length === 0) {
    throw new Error(`question "${id}" of type score requires criteria to be a non-empty array of levels`)
  }
  return { type, instructions: question.instructions, criteria }
}

/**
 * Whether a value is a plain object (not null, not an array).
 * @param value - candidate value.
 * @returns true for `{}`-like values.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalize one answer to a stable shape, keeping the endpoint's calibrated
 * numbers rather than collapsing them to a bare verdict.
 * @param id - question key.
 * @param answer - the endpoint's answer object.
 * @returns a flattened answer.
 */
function normalizeAnswer(id, answer) {
  if (typeof answer !== 'object' || answer === null) {
    throw new Error(`the endpoint returned no usable answer for "${id}"`)
  }
  // Only `choice` and `score` carry `confidence`; `noul` returns the probability alone.
  if (answer.type === 'noul') {
    return {
      id,
      type: 'bool',
      probability: answer.noul,
      decision: answer.noul >= 0.5,
    }
  }
  if (answer.type === 'choice') {
    return {
      id,
      type: 'choice',
      choice: answer.choice,
      probabilities: answer.probabilities,
      confidence: answer.confidence,
    }
  }
  return {
    id,
    type: 'score',
    score: answer.score,
    probabilities: answer.probabilities,
    confidence: answer.confidence,
    ...answer.legend === undefined ? {} : { legend: answer.legend },
  }
}

/**
 * Read one API-key reference from the profile's DSH credential store.
 *
 * The gateway key is normally already present there for the chat provider, so this
 * avoids duplicating the secret into a second environment variable. The store is a
 * simple YAML map; only the top-level `refs:` block of `KEY: value` pairs is read,
 * because that is where API-key references live.
 * @param name - credential reference name.
 * @returns the key, or undefined when absent or unreadable.
 */
function readCredentialStore(name) {
  try {
    const home = process.env.USERPROFILE ?? process.env.HOME
    if (home === undefined) return undefined
    const file = join(home, '.dsh', '.credentials.yaml')
    const text = readFileSync(file, 'utf8')
    let inRefs = false
    for (const line of text.split(/\r?\n/u)) {
      if (/^refs:\s*$/u.test(line)) {
        inRefs = true
        continue
      }
      // Any non-indented, non-empty line ends the block.
      if (inRefs && /^\S/u.test(line) && line.trim().length > 0) {
        inRefs = false
      }
      if (!inRefs) continue
      const match = line.match(/^\s+([A-Za-z0-9_\-\.]+)\s*:\s*(.+)$/u)
      if (match !== null && match[1] === name) {
        return match[2].trim().replace(/^["']|["']$/gu, '')
      }
    }
    return undefined
  }
  catch {
    return undefined
  }
}

/**
 * Resolve the API key: the environment variable wins, then the credential store.
 * @param envName - configured environment variable name.
 * @returns the key and where it came from, or undefined when neither source has it.
 */
function resolveApiKey(envName) {
  const fromEnv = process.env[envName]
  if (fromEnv !== undefined && fromEnv.length > 0) return { key: fromEnv, source: `env ${envName}` }
  const fromStore = readCredentialStore(envName)
  if (fromStore !== undefined && fromStore.length > 0) {
    return { key: fromStore, source: `credential store ${envName}` }
  }
  return undefined
}

/**
 * POST one decision request and return the parsed body.
 * @param url - full endpoint URL.
 * @param apiKey - bearer credential.
 * @param body - request payload.
 * @param signal - cooperative cancellation.
 * @param timeoutMs - per-request deadline.
 * @returns the parsed response body.
 */
async function postDecision(url, apiKey, body, signal, timeoutMs) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal])
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: combined,
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`System One returned HTTP ${response.status}: ${text.slice(0, 600)}`)
  }
  try {
    return JSON.parse(text)
  }
  catch {
    throw new Error(`System One returned a non-JSON body: ${text.slice(0, 600)}`)
  }
}

/** Model-facing description: what the tool decides, and the one shape rule that matters. */
const DESCRIPTION =
  'Ask a structured-decision model to judge evidence and return a calibrated probability per question, '
  + 'instead of generating text. Use it to classify, route, or gate: sort a support ticket into a team, '
  + 'decide whether a command is low risk enough to auto-approve, or check whether output meets a bar. '
  + 'Ask about the same evidence with several questions at once rather than calling repeatedly. '
  + 'Answers carry probabilities and confidence, so read the number rather than treating it as a verdict.'

/** Raw JSON Schema for the call arguments. */
const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['state', 'questions'],
  properties: {
    state: {
      type: 'string',
      description: 'The evidence to judge: the text, record, or situation every question refers to.',
    },
    questions: {
      type: 'object',
      description:
        `Questions keyed by id, at most ${MAX_QUESTIONS}. Each value is an object with "type" `
        + '(bool for a yes/no probability, choice for picking among options, score for a graded rating), '
        + '"instructions" (the question in natural language), and "criteria", whose required shape '
        + 'depends on the type: for bool an object with exactly the keys "true" and "false" describing '
        + 'the two outcomes; for choice an ordered object mapping option name to description; for score '
        + 'an ordered array of level descriptions. '
        + 'Include a catch-all option for choice questions so uncertain input has somewhere to land.',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'instructions'],
        properties: {
          type: {
            type: 'string',
            enum: ['bool', 'choice', 'score'],
            description: 'Question kind.',
          },
          instructions: {
            type: 'string',
            description: 'The question in natural language.',
          },
          criteria: {
            description:
              'For bool, an optional { "true": ..., "false": ... } object. For choice, an ordered '
              + 'object mapping option name to description. For score, an ordered array of level '
              + 'descriptions; levels are valued 0, 1, 2, …',
            oneOf: [
              { type: 'object', additionalProperties: true },
              { type: 'array' },
            ],
          },
        },
      },
    },
  },
}

/**
 * Unwrap a plain value from either a raw config field or a schemastery
 * `.volatile()` ref (`{ get(): T }`).
 * @param value - raw field or volatile ref.
 * @returns the underlying plain value.
 */
function unwrapConfigValue(value) {
  if (typeof value === 'object' && value !== null && typeof value.get === 'function') {
    return value.get()
  }
  return value
}

/**
 * Snapshot a plugin config row into plain values, unwrapping any `.volatile()` refs.
 * @param row - config object passed by Cordis or a plain row object.
 * @returns plain config object safe for JSON serialization.
 */
function readConfigRow(row) {
  const src = row ?? {}
  const out = {}
  for (const field of ['preset', 'baseURL', 'model', 'apiKeyEnv', 'timeoutMs']) {
    const val = unwrapConfigValue(src[field])
    if (val !== undefined) out[field] = val
  }
  return out
}

/**
 * Merge one row with its preset, where an explicitly set row field wins.
 * @param row - the resolved plugin row config.
 * @returns the effective endpoint, model, credential name, and timeout.
 */
function resolveRoute(row) {
  const plain = readConfigRow(row)
  const preset = typeof plain.preset === 'string' ? PRESETS[plain.preset] : undefined
  const pick = (field, fallback) => {
    const value = plain[field]
    if (typeof value === 'string' && value.length > 0) return value
    if (preset !== undefined && typeof preset[field] === 'string') return preset[field]
    return fallback
  }
  return {
    baseURL: pick('baseURL', DEFAULT_BASE_URL),
    model: pick('model', 'intern-decision-4b'),
    apiKeyEnv: pick('apiKeyEnv', 'DISCOVERY_API_KEY'),
    timeoutMs: Number.isFinite(plain.timeoutMs) && plain.timeoutMs > 0 ? plain.timeoutMs : 60_000,
  }
}

/**
 * List the models a gateway advertises, so a rejected model id can name the
 * alternatives instead of surfacing a bare 404.
 * @param baseURL - endpoint base.
 * @param apiKey - bearer credential.
 * @returns decision model ids when the listing is readable, else undefined.
 */
async function listDecisionModels(baseURL, apiKey) {
  try {
    const response = await fetch(`${baseURL.replace(/\/+$/u, '')}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) return undefined
    const body = await response.json()
    const decision = Array.isArray(body?.models)
      ? body.models.map(entry => entry?.name).filter(name => typeof name === 'string')
      : []
    return decision.length > 0 ? decision : undefined
  }
  catch {
    return undefined
  }
}

/**
 * Inspect whether a credential name is available without ever returning its value.
 * @param envName - configured environment variable / credential reference name.
 * @returns presence flag and human-readable source label.
 */
function inspectCredentialStatus(envName) {
  const fromEnv = process.env[envName]
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return { found: true, source: 'env', apiKeyEnv: envName }
  }
  const fromStore = readCredentialStore(envName)
  if (fromStore !== undefined && fromStore.length > 0) {
    return { found: true, source: 'credential-store', apiKeyEnv: envName }
  }
  return { found: false, source: 'missing', apiKeyEnv: envName }
}

/**
 * Send a JSON response with no-store caching.
 * @param res - HTTP response.
 * @param status - HTTP status code.
 * @param data - JSON-serializable body.
 */
function sendJson(res, status, data) {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  })
  res.end(payload)
}

/**
 * Basic same-origin check for mutating requests from the settings UI.
 * @param req - HTTP request.
 * @returns true when Origin is absent or matches Host.
 */
function isSameOriginRequest(req) {
  const origin = req.headers?.origin
  const host = req.headers?.host
  if (!origin || !host) return true
  try {
    return new URL(origin).host === host
  }
  catch {
    return false
  }
}

/**
 * Read and parse a small JSON request body.
 * @param req - HTTP request.
 * @returns parsed object (or `{}` for an empty body).
 */
async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) {
      throw new Error('Request body too large')
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text.length === 0) return {}
  const parsed = JSON.parse(text)
  if (!isPlainObject(parsed)) {
    throw new Error('Request body must be a JSON object')
  }
  return parsed
}

/**
 * Validate and normalize a raw settings payload from the web UI.
 * Empty string values clear the override so the field falls back to the preset.
 * @param input - raw object from the client.
 * @returns cleaned row config object.
 */
function normalizeConfigInput(input) {
  const next = {}
  if (typeof input.preset === 'string' && input.preset.trim().length > 0) {
    const preset = input.preset.trim()
    if (!Object.hasOwn(PRESETS, preset)) {
      throw new Error(`未知预设 "${preset}"，可选值：${Object.keys(PRESETS).join(', ')}`)
    }
    next.preset = preset
  }
  for (const field of ['baseURL', 'model', 'apiKeyEnv']) {
    if (typeof input[field] === 'string') {
      const value = input[field].trim()
      if (value.length > 0) next[field] = value
    }
  }
  if (next.baseURL !== undefined) {
    try {
      const parsed = new URL(next.baseURL)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('协议必须为 http 或 https')
      }
    }
    catch (err) {
      throw new Error(`baseURL 无效：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (input.timeoutMs !== undefined && input.timeoutMs !== '' && input.timeoutMs !== null) {
    const num = Number(input.timeoutMs)
    if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
      throw new Error('timeoutMs 必须为正整数（毫秒）')
    }
    next.timeoutMs = num
  }
  return next
}

/**
 * Probe the configured gateway using `/models` first, falling back to a minimal
 * `/systemone` boolean call when `/models` is unavailable.
 * @param route - effective route settings.
 * @returns probe result with latency and any advertised model names.
 */
async function probeGateway(route) {
  const resolved = resolveApiKey(route.apiKeyEnv)
  if (resolved === undefined) {
    return {
      connected: false,
      error: `未找到 API Key：请设置环境变量 ${route.apiKeyEnv}，或在 ~/.dsh/.credentials.yaml 的 refs: 段中添加同名项。`,
      credential: inspectCredentialStatus(route.apiKeyEnv),
    }
  }
  const start = Date.now()
  const base = route.baseURL.replace(/\/+$/u, '')
  const timeoutMs = Math.min(route.timeoutMs, 15_000)

  try {
    const modelsRes = await fetch(`${base}/models`, {
      headers: { authorization: `Bearer ${resolved.key}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (modelsRes.ok) {
      const body = await modelsRes.json().catch(() => null)
      const models = Array.isArray(body?.models)
        ? body.models.map(entry => entry?.name).filter(n => typeof n === 'string')
        : Array.isArray(body?.data)
          ? body.data.map(entry => entry?.id).filter(n => typeof n === 'string')
          : []
      const hasModel = models.length === 0 || models.includes(route.model)
      return {
        connected: true,
        via: 'models',
        latencyMs: Date.now() - start,
        modelAvailable: hasModel,
        models: models.slice(0, 20),
        credential: inspectCredentialStatus(route.apiKeyEnv),
      }
    }
  }
  catch {
    // Fall through to a direct /systemone probe for gateways without /models.
  }

  try {
    const res = await postDecision(`${base}/systemone`, resolved.key, {
      model: route.model,
      state: 'connectivity check',
      questions: {
        ok: {
          type: 'noul',
          instructions: 'Is this a connectivity check?',
          criteria: { true: 'Yes', false: 'No' },
        },
      },
    }, undefined, timeoutMs)
    return {
      connected: typeof res?.answers === 'object' && res.answers !== null,
      via: 'systemone',
      latencyMs: Date.now() - start,
      modelAvailable: true,
      credential: inspectCredentialStatus(route.apiKeyEnv),
    }
  }
  catch (err) {
    return {
      connected: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
      credential: inspectCredentialStatus(route.apiKeyEnv),
    }
  }
}

/**
 * Register the decision tool and optional web settings routes.
 * @param ctx - host context providing the tool registry.
 * @param config - the plugin row's resolved configuration.
 */
export function apply(ctx, config) {
  let currentRow = readConfigRow(config)
  let settings = resolveRoute(currentRow)
  let settingsService = null

  const buildStatusPayload = () => {
    const resolved = resolveRoute(currentRow)
    return {
      config: {
        preset: typeof currentRow.preset === 'string' ? currentRow.preset : '',
        baseURL: typeof currentRow.baseURL === 'string' ? currentRow.baseURL : '',
        model: typeof currentRow.model === 'string' ? currentRow.model : '',
        apiKeyEnv: typeof currentRow.apiKeyEnv === 'string' ? currentRow.apiKeyEnv : '',
        timeoutMs: Number.isFinite(currentRow.timeoutMs) ? currentRow.timeoutMs : '',
      },
      resolved,
      presets: PRESETS,
      credential: inspectCredentialStatus(resolved.apiKeyEnv),
      writable: Boolean(settingsService?.writable && typeof settingsService.update === 'function'),
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (settingsCtx) => {
      settingsService = settingsCtx.settings
      let disposePolicy = () => {}
      if (typeof settingsCtx.settings?.configure === 'function') {
        try {
          disposePolicy = settingsCtx.settings.configure({ auto: false })
        }
        catch {
          // Ignore duplicate policy registration during hot reload.
        }
      }
      return () => {
        disposePolicy()
        if (settingsService === settingsCtx.settings) {
          settingsService = null
        }
      }
    })

    ctx.inject(['webServer'], (webServerCtx) => {
      const handler = async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://dsh.local')

        if (req.method === 'GET' && url.pathname === `${API_PREFIX}/status`) {
          sendJson(res, 200, { ok: true, value: buildStatusPayload() })
          return
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'Method not allowed' } })
          return
        }

        if (!isSameOriginRequest(req)) {
          sendJson(res, 403, { ok: false, error: { code: 'csrf-rejected', message: 'Cross-origin request rejected' } })
          return
        }

        let body
        try {
          body = await readJsonBody(req)
        }
        catch (err) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: err instanceof Error ? err.message : String(err) } })
          return
        }

        if (url.pathname === `${API_PREFIX}/save`) {
          let nextRow
          try {
            nextRow = normalizeConfigInput(body)
          }
          catch (err) {
            sendJson(res, 400, { ok: false, error: { code: 'invalid-config', message: err instanceof Error ? err.message : String(err) } })
            return
          }

          currentRow = nextRow
          settings = resolveRoute(currentRow)

          let persisted = false
          let persistError
          if (settingsService?.writable && typeof settingsService.update === 'function') {
            try {
              if (typeof settingsService.replace === 'function') {
                await settingsService.replace(SETTINGS_NS, nextRow)
              }
              else {
                await settingsService.update(SETTINGS_NS, nextRow)
              }
              persisted = true
            }
            catch (err) {
              persistError = err instanceof Error ? err.message : String(err)
            }
          }

          sendJson(res, 200, {
            ok: true,
            value: {
              ...buildStatusPayload(),
              persisted,
              ...(persistError === undefined ? {} : { persistError }),
            },
          })
          return
        }

        if (url.pathname === `${API_PREFIX}/test`) {
          let route = settings
          if (Object.keys(body).length > 0) {
            try {
              route = resolveRoute(normalizeConfigInput(body))
            }
            catch (err) {
              sendJson(res, 400, { ok: false, error: { code: 'invalid-config', message: err instanceof Error ? err.message : String(err) } })
              return
            }
          }
          const result = await probeGateway(route)
          sendJson(res, 200, { ok: true, value: result })
          return
        }

        sendJson(res, 404, { ok: false, error: { code: 'not-found', message: 'Endpoint not found' } })
      }

      const disposeRoute = webServerCtx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler,
      })
      return () => {
        if (typeof disposeRoute === 'function') disposeRoute()
      }
    })
  }

  ctx.tools.register({
    name: 'systemone_judge',
    description: DESCRIPTION,
    parameters: PARAMETERS,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['model', 'answers'],
        properties: {
          model: { type: 'string' },
          answers: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              required: ['id', 'type'],
              properties: {
                id: { type: 'string' },
                type: { type: 'string' },
                probability: { type: 'number' },
                decision: { type: 'boolean' },
                choice: { type: 'string' },
                score: { type: 'number' },
                legend: { type: 'object', additionalProperties: true },
                confidence: { type: 'number' },
                probabilities: { type: 'object', additionalProperties: true },
              },
            },
          },
          usage: { type: 'object', additionalProperties: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: JSON.stringify(value.answers, null, 2),
      }],
    },
    async execute(args, exec) {
      const questions = args?.questions ?? {}
      const ids = Object.keys(questions)
      if (ids.length === 0) throw new Error('at least one question is required')
      if (ids.length > MAX_QUESTIONS) {
        throw new Error(`at most ${MAX_QUESTIONS} questions are allowed, received ${ids.length}`)
      }

      const resolved = resolveApiKey(settings.apiKeyEnv)
      if (resolved === undefined) {
        throw new Error(
          `no API key found: set the ${settings.apiKeyEnv} environment variable, or store it under that `
          + 'name in the DSH credential store. Create a key in the TokenPlan console under "API Key".',
        )
      }
      const apiKey = resolved.key

      const wireQuestions = Object.fromEntries(
        ids.map(id => [id, toWireQuestion(id, questions[id])]),
      )
      const url = `${settings.baseURL.replace(/\/+$/u, '')}/systemone`
      let body
      try {
        body = await postDecision(url, apiKey, {
          model: settings.model,
          state: args.state,
          questions: wireQuestions,
        }, exec.signal, settings.timeoutMs)
      }
      catch (error) {
        // A rejected model id is the likeliest misconfiguration after a gateway
        // switch, so name the models that gateway actually offers.
        if (/model_not_available|not supported|unsupported model/iu.test(error.message)) {
          const available = await listDecisionModels(settings.baseURL, apiKey)
          if (available !== undefined && !available.includes(settings.model)) {
            throw new Error(
              `${error.message}\n\nModel "${settings.model}" is not available on ${settings.baseURL}. `
              + `Decision models advertised there: ${available.join(', ')}. `
              + 'Set `model` (and `preset`, if switching gateways) on the tool-systemone row.',
            )
          }
        }
        throw error
      }

      const rawAnswers = body?.answers
      if (typeof rawAnswers !== 'object' || rawAnswers === null) {
        throw new Error('System One response did not include an answers object')
      }
      return {
        model: settings.model,
        answers: ids.map(id => normalizeAnswer(id, rawAnswers[id])),
        usage: body?.usage,
      }
    },
  })
}
