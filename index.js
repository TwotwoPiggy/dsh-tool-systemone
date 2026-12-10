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
  preset: z.union(Object.keys(PRESETS))
    .description('Known gateway to fill unset endpoint, model, and credential fields.'),
  apiKeyEnv: z.string()
    .description('Credential name: an environment variable, else a `refs:` entry in the DSH credential store.'),
  baseURL: z.string()
    .description('Endpoint base; the plugin appends `/systemone`.'),
  model: z.string()
    .description('Decision model id, which must support the System One protocol on that gateway.'),
  timeoutMs: z.natural()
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
 * Merge one row with its preset, where an explicitly set row field wins.
 * @param row - the resolved plugin row config.
 * @returns the effective endpoint, model, credential name, and timeout.
 */
function resolveRoute(row) {
  const preset = typeof row.preset === 'string' ? PRESETS[row.preset] : undefined
  const pick = (field, fallback) => {
    const value = row[field]
    if (typeof value === 'string' && value.length > 0) return value
    if (preset !== undefined && typeof preset[field] === 'string') return preset[field]
    return fallback
  }
  return {
    baseURL: pick('baseURL', DEFAULT_BASE_URL),
    model: pick('model', 'intern-decision-4b'),
    apiKeyEnv: pick('apiKeyEnv', 'DISCOVERY_API_KEY'),
    timeoutMs: Number.isFinite(row.timeoutMs) && row.timeoutMs > 0 ? row.timeoutMs : 60_000,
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
 * Register the decision tool.
 * @param ctx - host context providing the tool registry.
 * @param config - the plugin row's resolved configuration.
 */
export function apply(ctx, config) {
  const row = config ?? {}
  const settings = resolveRoute(row)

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
