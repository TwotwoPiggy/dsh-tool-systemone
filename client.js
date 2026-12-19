window.__ModuleLoader__.load({
  id: 'dsh-tool-systemone',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var react = require('react')

    var inject = ['slots']

    function apply(ctx) {
      var reactModule =
        typeof window !== 'undefined' && window.React
          ? window.React
          : typeof react !== 'undefined'
            ? react
            : null

      function SystemOneSection() {
        if (!reactModule) {
          return null
        }

        var e = reactModule.createElement
        var statusState = reactModule.useState(null)
        var status = statusState[0]
        var setStatus = statusState[1]

        var formState = reactModule.useState({
          preset: 'intern-tokenplan',
          baseURL: '',
          model: '',
          apiKeyEnv: '',
          timeoutMs: '',
        })
        var form = formState[0]
        var setForm = formState[1]

        var loadingState = reactModule.useState(false)
        var loading = loadingState[0]
        var setLoading = loadingState[1]

        var savingState = reactModule.useState(false)
        var saving = savingState[0]
        var setSaving = savingState[1]

        var testingState = reactModule.useState(false)
        var testing = testingState[0]
        var setTesting = testingState[1]

        var noticeState = reactModule.useState(null)
        var notice = noticeState[0]
        var setNotice = noticeState[1]

        var syncFormFromStatus = function (value) {
          var cfg = value && value.config ? value.config : {}
          setForm({
            preset: typeof cfg.preset === 'string' ? cfg.preset : '',
            baseURL: typeof cfg.baseURL === 'string' ? cfg.baseURL : '',
            model: typeof cfg.model === 'string' ? cfg.model : '',
            apiKeyEnv: typeof cfg.apiKeyEnv === 'string' ? cfg.apiKeyEnv : '',
            timeoutMs:
              typeof cfg.timeoutMs === 'number' || (typeof cfg.timeoutMs === 'string' && cfg.timeoutMs !== '')
                ? String(cfg.timeoutMs)
                : '',
          })
        }

        var loadStatus = async function (shouldSyncForm) {
          setLoading(true)
          try {
            var res = await fetch('/api/dsh-systemone/status')
            var json = await res.json()
            if (json && json.ok) {
              setStatus(json.value)
              if (shouldSyncForm) {
                syncFormFromStatus(json.value)
              }
            }
            else {
              setNotice({
                kind: 'error',
                text: '读取配置失败：' + ((json && json.error && json.error.message) || '未知错误'),
              })
            }
          }
          catch (err) {
            setNotice({
              kind: 'error',
              text: '无法连接宿主接口：' + (err && err.message ? err.message : String(err)),
            })
          }
          finally {
            setLoading(false)
          }
        }

        reactModule.useEffect(function () {
          loadStatus(true)
        }, [])

        var updateField = function (field, value) {
          setForm(function (prev) {
            var next = Object.assign({}, prev)
            next[field] = value
            return next
          })
        }

        var handleSave = async function () {
          setSaving(true)
          setNotice(null)
          try {
            var res = await fetch('/api/dsh-systemone/save', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(form),
            })
            var json = await res.json()
            if (json && json.ok) {
              setStatus(json.value)
              syncFormFromStatus(json.value)
              if (json.value.persisted) {
                setNotice({ kind: 'success', text: '配置已保存并持久化到当前 profile，立即生效。' })
              }
              else if (json.value.persistError) {
                setNotice({
                  kind: 'info',
                  text: '配置已在当前会话生效，但持久化写入失败：' + json.value.persistError,
                })
              }
              else {
                setNotice({
                  kind: 'info',
                  text: '配置已在当前会话生效（当前宿主未开启 settings 持久化写入）。',
                })
              }
            }
            else {
              setNotice({
                kind: 'error',
                text: '保存失败：' + ((json && json.error && json.error.message) || '未知错误'),
              })
            }
          }
          catch (err) {
            setNotice({
              kind: 'error',
              text: '保存请求失败：' + (err && err.message ? err.message : String(err)),
            })
          }
          finally {
            setSaving(false)
          }
        }

        var handleTest = async function () {
          setTesting(true)
          setNotice({ kind: 'info', text: '正在测试网关连通性与凭据...' })
          try {
            var res = await fetch('/api/dsh-systemone/test', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(form),
            })
            var json = await res.json()
            if (!json || !json.ok) {
              setNotice({
                kind: 'error',
                text: '测试请求失败：' + ((json && json.error && json.error.message) || '未知错误'),
              })
              return
            }
            var result = json.value || {}
            if (result.connected) {
              var extra = ''
              if (result.modelAvailable === false && Array.isArray(result.models) && result.models.length > 0) {
                extra = '（注意：当前模型不在网关列表中，可用模型：' + result.models.join(', ') + '）'
              }
              setNotice({
                kind: result.modelAvailable === false ? 'info' : 'success',
                text:
                  '连通性测试通过（通过 /' +
                  (result.via || 'systemone') +
                  '，耗时 ' +
                  (result.latencyMs != null ? result.latencyMs : '?') +
                  ' ms）。' +
                  extra,
              })
            }
            else {
              setNotice({
                kind: 'error',
                text: '连通性测试未通过：' + (result.error || '网关无响应'),
              })
            }
          }
          catch (err) {
            setNotice({
              kind: 'error',
              text: '测试调用失败：' + (err && err.message ? err.message : String(err)),
            })
          }
          finally {
            setTesting(false)
          }
        }

        var handleResetPreset = function () {
          setForm({
            preset: 'intern-tokenplan',
            baseURL: '',
            model: '',
            apiKeyEnv: '',
            timeoutMs: '',
          })
          setNotice({
            kind: 'info',
            text: '已填入默认预设（intern-tokenplan），点击「保存配置」后生效。',
          })
        }

        var presets = (status && status.presets) || {}
        var presetKeys = Object.keys(presets)
        var selectedPresetDefaults = form.preset && presets[form.preset] ? presets[form.preset] : null
        var resolved = (status && status.resolved) || null
        var credential = (status && status.credential) || null

        var credentialLabel = '未检测'
        var credentialColor = 'var(--dsw-alias-label-secondary, #888)'
        if (credential) {
          if (credential.found && credential.source === 'env') {
            credentialLabel = '已就绪 (环境变量 ' + credential.apiKeyEnv + ')'
            credentialColor = 'var(--dsw-alias-label-success, #2e7d32)'
          }
          else if (credential.found && credential.source === 'credential-store') {
            credentialLabel = '已就绪 (凭据库 refs: ' + credential.apiKeyEnv + ')'
            credentialColor = 'var(--dsw-alias-label-success, #2e7d32)'
          }
          else {
            credentialLabel = '未检测到 (' + credential.apiKeyEnv + ')'
            credentialColor = 'var(--dsw-alias-label-danger, #d32f2f)'
          }
        }

        var cardStyle = {
          background: 'var(--dsw-alias-bg-layer-2, #f5f5f5)',
          border: '1px solid var(--dsw-alias-border-l2, #e0e0e0)',
          borderRadius: '8px',
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          fontSize: '13px',
        }

        var rowStyle = {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
        }

        var fieldGroupStyle = {
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
        }

        var labelStyle = {
          fontSize: '12px',
          color: 'var(--dsw-alias-label-secondary, #666)',
          fontWeight: 500,
        }

        var inputStyle = {
          width: '100%',
          boxSizing: 'border-box',
          padding: '8px 10px',
          borderRadius: '6px',
          border: '1px solid var(--dsw-alias-border-l2, #ccc)',
          background: 'var(--dsw-alias-bg-layer-1, #fff)',
          color: 'var(--dsw-alias-label-primary, #222)',
          fontSize: '13px',
          outline: 'none',
        }

        var hintStyle = {
          fontSize: '11px',
          color: 'var(--dsw-alias-label-tertiary, #888)',
        }

        var noticeBorderColor =
          notice && notice.kind === 'success'
            ? 'var(--dsw-alias-label-success, #2e7d32)'
            : notice && notice.kind === 'error'
              ? 'var(--dsw-alias-label-danger, #d32f2f)'
              : 'var(--dsw-alias-button-info-fill, #1976d2)'

        return e(
          'div',
          {
            style: {
              padding: '20px',
              maxWidth: '720px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            },
          },
          e('h2', { style: { margin: 0, fontSize: '18px', fontWeight: 600 } }, 'System One 决策工具设置'),
          e(
            'p',
            {
              style: {
                margin: 0,
                color: 'var(--dsw-alias-label-secondary, #666)',
                fontSize: '13px',
                lineHeight: 1.6,
              },
            },
            '配置 systemone_judge 工具调用的 TypeSafe System One 决策网关、模型与凭据引用名（仅读取环境变量或 ~/.dsh/.credentials.yaml 的 refs: 段，不保存明文 API Key）。',
          ),
          resolved &&
            e(
              'div',
              { style: cardStyle },
              e(
                'div',
                { style: rowStyle },
                e('span', { style: { color: 'var(--dsw-alias-label-secondary, #666)' } }, '凭据状态'),
                e('strong', { style: { color: credentialColor } }, credentialLabel),
              ),
              e(
                'div',
                { style: rowStyle },
                e('span', { style: { color: 'var(--dsw-alias-label-secondary, #666)' } }, '生效端点'),
                e('code', { style: { fontSize: '12px' } }, resolved.baseURL.replace(/\/+$/, '') + '/systemone'),
              ),
              e(
                'div',
                { style: rowStyle },
                e('span', { style: { color: 'var(--dsw-alias-label-secondary, #666)' } }, '生效模型'),
                e('code', { style: { fontSize: '12px' } }, resolved.model),
              ),
              e(
                'div',
                { style: rowStyle },
                e('span', { style: { color: 'var(--dsw-alias-label-secondary, #666)' } }, '单次超时'),
                e('code', { style: { fontSize: '12px' } }, resolved.timeoutMs + ' ms'),
              ),
              e(
                'div',
                { style: rowStyle },
                e('span', { style: { color: 'var(--dsw-alias-label-secondary, #666)' } }, '保存模式'),
                e(
                  'span',
                  { style: { fontSize: '12px' } },
                  status.writable ? 'profile 实时持久化' : '仅当前会话内存生效',
                ),
              ),
            ),
          e(
            'div',
            { style: Object.assign({}, cardStyle, { gap: '14px' }) },
            e(
              'div',
              { style: fieldGroupStyle },
              e('label', { style: labelStyle }, '预设网关 (preset)'),
              e(
                'select',
                {
                  value: form.preset,
                  onChange: function (ev) {
                    updateField('preset', ev.target.value)
                  },
                  style: inputStyle,
                },
                e('option', { value: '' }, '自定义（不使用预设）'),
                presetKeys.map(function (key) {
                  return e('option', { key: key, value: key }, key + ' — ' + presets[key].baseURL)
                }),
              ),
              selectedPresetDefaults &&
                e(
                  'span',
                  { style: hintStyle },
                  '预设默认值：' +
                    selectedPresetDefaults.model +
                    ' | ' +
                    selectedPresetDefaults.apiKeyEnv +
                    '（下方留空即沿用预设）',
                ),
            ),
            e(
              'div',
              { style: fieldGroupStyle },
              e('label', { style: labelStyle }, '端点基址 (baseURL)'),
              e('input', {
                type: 'text',
                value: form.baseURL,
                placeholder: (selectedPresetDefaults && selectedPresetDefaults.baseURL) || 'https://discovery-api.intern-ai.org.cn/v1',
                onChange: function (ev) {
                  updateField('baseURL', ev.target.value)
                },
                style: inputStyle,
              }),
              e('span', { style: hintStyle }, '插件会自动在末尾追加 /systemone'),
            ),
            e(
              'div',
              { style: fieldGroupStyle },
              e('label', { style: labelStyle }, '决策模型 ID (model)'),
              e('input', {
                type: 'text',
                value: form.model,
                placeholder: (selectedPresetDefaults && selectedPresetDefaults.model) || 'intern-decision-4b',
                onChange: function (ev) {
                  updateField('model', ev.target.value)
                },
                style: inputStyle,
              }),
            ),
            e(
              'div',
              { style: fieldGroupStyle },
              e('label', { style: labelStyle }, '凭据引用名 (apiKeyEnv)'),
              e('input', {
                type: 'text',
                value: form.apiKeyEnv,
                placeholder: (selectedPresetDefaults && selectedPresetDefaults.apiKeyEnv) || 'DISCOVERY_API_KEY',
                onChange: function (ev) {
                  updateField('apiKeyEnv', ev.target.value)
                },
                style: inputStyle,
              }),
              e('span', { style: hintStyle }, '填写环境变量名或 ~/.dsh/.credentials.yaml 中 refs: 下的键名，不要填密钥值本身'),
            ),
            e(
              'div',
              { style: fieldGroupStyle },
              e('label', { style: labelStyle }, '单次请求超时 (timeoutMs)'),
              e('input', {
                type: 'number',
                min: 1000,
                step: 1000,
                value: form.timeoutMs,
                placeholder: '60000',
                onChange: function (ev) {
                  updateField('timeoutMs', ev.target.value)
                },
                style: inputStyle,
              }),
            ),
          ),
          e(
            'div',
            { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' } },
            e(
              'button',
              {
                onClick: handleSave,
                disabled: saving,
                style: {
                  padding: '8px 16px',
                  borderRadius: '6px',
                  background: 'var(--dsw-alias-button-info-fill, #1976d2)',
                  color: '#fff',
                  border: 'none',
                  cursor: saving ? 'wait' : 'pointer',
                  fontWeight: 500,
                  fontSize: '13px',
                },
              },
              saving ? '保存中...' : '保存配置',
            ),
            e(
              'button',
              {
                onClick: handleTest,
                disabled: testing,
                style: {
                  padding: '8px 16px',
                  borderRadius: '6px',
                  background: 'var(--dsw-alias-bg-layer-2, #f0f0f0)',
                  color: 'var(--dsw-alias-label-primary, #333)',
                  border: '1px solid var(--dsw-alias-border-l2, #ccc)',
                  cursor: testing ? 'wait' : 'pointer',
                  fontSize: '13px',
                },
              },
              testing ? '测试中...' : '测试连通性',
            ),
            e(
              'button',
              {
                onClick: handleResetPreset,
                style: {
                  padding: '8px 12px',
                  borderRadius: '6px',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-secondary, #666)',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: '13px',
                },
              },
              '恢复预设默认',
            ),
            e(
              'button',
              {
                onClick: function () {
                  loadStatus(true)
                },
                disabled: loading,
                style: {
                  padding: '8px 12px',
                  borderRadius: '6px',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-secondary, #666)',
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: '13px',
                },
              },
              loading ? '刷新中...' : '刷新状态',
            ),
          ),
          notice &&
            e(
              'div',
              {
                style: {
                  padding: '10px 14px',
                  borderRadius: '6px',
                  background: 'var(--dsw-alias-bg-layer-2, #f9f9f9)',
                  borderLeft: '4px solid ' + noticeBorderColor,
                  fontSize: '13px',
                  lineHeight: 1.5,
                },
              },
              notice.text,
            ),
        )
      }

      ctx.slots.inject('settings.section', function () {
        ctx.slots.register(
          {
            name: 'settings.section',
            id: 'systemone',
            order: 46,
            label: function () {
              return 'System One'
            },
          },
          SystemOneSection,
        )
      })
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
