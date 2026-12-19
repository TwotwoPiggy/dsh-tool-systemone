// 冒烟测试：用假 ctx 加载插件，校验工具注册、设置路由 (/api/dsh-systemone/*) 与 client.js 菜单注册。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import vm from 'node:vm'
import { apply, Config, PRESETS } from '../index.js'

// 1. 仅 tools 服务（无 webServer / settings）仍可正常加载
const registered = []
apply({ tools: { register: def => registered.push(def) } }, {})
const tool = registered[0]
assert.equal(tool.name, 'systemone_judge')
console.log('registered tool:', tool.name)
console.log('params required:', tool.parameters.required)
console.log('presets:', Object.keys(PRESETS))
console.log('config schema keys:', Object.keys(Config.dict ?? {}))
for (const [key, field] of Object.entries(Config.dict ?? {})) {
  assert.equal(field.meta?.volatile, true, `Config.${key} must be marked .volatile()`)
}

// 2. 模拟 webServer + settings 软注入
const routes = []
const replaced = []
let autoPolicy = null
const mockCtx = {
  tools: { register: () => {} },
  inject(deps, cb) {
    if (deps.includes('settings')) {
      cb({
        settings: {
          writable: true,
          configure: policy => { autoPolicy = policy; return () => {} },
          replace: async (ns, section) => { replaced.push({ ns, section }) },
          update: async (ns, patch) => { replaced.push({ ns, patch }) },
        },
      })
    }
    if (deps.includes('webServer')) {
      cb({
        webServer: {
          register: route => { routes.push(route); return () => {} },
        },
      })
    }
  },
}

apply(mockCtx, Config({ preset: 'intern-tokenplan' }))
assert.deepEqual(autoPolicy, { auto: false })
assert.equal(routes.length, 1)
assert.equal(routes[0].path, '/api/dsh-systemone')

async function callRoute(method, path, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  req.method = method
  req.url = path
  req.headers = { host: 'localhost:3000', origin: 'http://localhost:3000' }
  let statusCode = 0
  let raw = ''
  const res = {
    writeHead(code) { statusCode = code },
    end(chunk) { raw = chunk ? String(chunk) : '' },
  }
  await routes[0].handler(req, res)
  return { statusCode, json: JSON.parse(raw) }
}

const statusRes = await callRoute('GET', '/api/dsh-systemone/status')
assert.equal(statusRes.statusCode, 200)
assert.equal(statusRes.json.ok, true)
assert.equal(statusRes.json.value.writable, true)
assert.equal(statusRes.json.value.config.preset, 'intern-tokenplan')
assert.equal(statusRes.json.value.config.baseURL, '')
assert.equal(statusRes.json.value.config.model, '')
assert.equal(statusRes.json.value.config.apiKeyEnv, '')
assert.equal(statusRes.json.value.resolved.model, 'intern-decision-4b')

const badSave = await callRoute('POST', '/api/dsh-systemone/save', { preset: 'non-existent' })
assert.equal(badSave.statusCode, 400)
assert.equal(badSave.json.ok, false)

const saveRes = await callRoute('POST', '/api/dsh-systemone/save', {
  preset: 'system-one-dev',
  model: 'jev-custom',
  timeoutMs: '15000',
})
assert.equal(saveRes.statusCode, 200)
assert.equal(saveRes.json.value.persisted, true)
assert.equal(saveRes.json.value.resolved.model, 'jev-custom')
assert.equal(saveRes.json.value.resolved.timeoutMs, 15000)
assert.equal(replaced.length, 1)
assert.equal(replaced[0].ns, 'tool-systemone')
console.log('settings API check: OK')

// 3. 验证 client.js 的 __ModuleLoader__.load 包装与 settings.section 注册
const clientCode = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let loadedModule = null
const sandbox = {
  window: {
    __ModuleLoader__: {
      load(def) { loadedModule = def },
    },
  },
  console,
}
vm.runInNewContext(clientCode, sandbox, { filename: 'client.js' })
assert.equal(loadedModule?.id, 'dsh-tool-systemone')
const clientExports = loadedModule.factory(() => ({
  useState: init => [init, () => {}],
  useEffect: () => {},
  createElement: () => null,
}))
assert.deepEqual(Array.from(clientExports.inject), ['slots'])

const slotRegs = []
clientExports.apply({
  slots: {
    inject: (_name, cb) => cb(),
    register: (opts, comp) => slotRegs.push({ opts, comp }),
  },
})
assert.equal(slotRegs.length, 1)
assert.equal(slotRegs[0].opts.name, 'settings.section')
assert.equal(slotRegs[0].opts.id, 'systemone')
assert.equal(slotRegs[0].opts.label(), 'System One')
console.log('client settings.section check: OK')
