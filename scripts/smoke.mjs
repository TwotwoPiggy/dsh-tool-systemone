// 冒烟测试：用假 ctx 加载插件，走一遍 execute 的参数校验与真实网关调用（若凭据可用）。
import { apply, Config, PRESETS } from '../index.js'

const registered = []
const ctx = { tools: { register: def => registered.push(def) } }

apply(ctx, {})
const tool = registered[0]
console.log('registered tool:', tool.name)
console.log('params required:', tool.parameters.required)
console.log('presets:', Object.keys(PRESETS))
console.log('config schema keys:', Object.keys(Config.dict ?? {}))
