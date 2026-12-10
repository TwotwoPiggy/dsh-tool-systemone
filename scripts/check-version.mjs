// 发布前校验：标签名必须与 package.json 的 version 一致，避免「打了 tag 但版本号没动」。
// 只在 CI（存在 GITHUB_REF_NAME 且是 tag 触发）时做严格比对；本地手动跑只打印信息。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

const tag = process.env.GITHUB_REF_NAME ?? ''
const refType = process.env.GITHUB_REF_TYPE ?? ''

console.log(`package: ${pkg.name}@${pkg.version}`)

if (pkg.private === true) {
  console.error('FAIL: package.json 里 private 仍为 true，无法发布。')
  process.exit(1)
}

if (refType !== 'tag' || !tag) {
  console.log(`skip tag check (GITHUB_REF_TYPE=${refType || '<unset>'}, GITHUB_REF_NAME=${tag || '<unset>'})`)
  process.exit(0)
}

// 允许 v1.2.3 和 1.2.3 两种写法。
const tagVersion = tag.replace(/^v/, '')

if (tagVersion !== pkg.version) {
  console.error(`FAIL: tag ${tag} 与 package.json version ${pkg.version} 不一致。`)
  console.error('先改 package.json 的 version，再打对应的 tag。')
  process.exit(1)
}

// 预发布（1.0.0-beta.1）必须以 beta/next 之类的 dist-tag 发布，否则会顶掉 latest。
if (/-/.test(pkg.version)) {
  console.log(`预发布版本，发布时应使用 --tag next（工作流已自动处理）`)
}

console.log(`OK: tag ${tag} 与 version ${pkg.version} 一致`)
