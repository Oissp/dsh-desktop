// 真引擎 RPC 验证套件：对升级后的 dsh 引擎做端到端冒烟。
//
// 前置：先启动真实桌面应用（不要裸 spawn `dsh web`，脱离 Electron 时 /api 路由挂不出来）：
//   npx electron . --remote-debugging-port=9222
// 然后运行（脚本会自己等引擎 UI 稳定，不必手动掐时间）：
//   node scripts/verify-engine-rpc.mjs [cdp端口，默认 9222]
//
// 流程：经 CDP `Network.getCookies` 取引擎会话 Cookie（仅驻内存），对
// `/api/<namespace>/<method>` 跑 models/catalog / list / create / prompt+cancel /
// 持久化复查。wire 格式（详见 dsh-client-connection 与 dsh-api-gateway 源码）：
// - body 是信封 {"type":"client-request","rpcId":...,"method":"<endpoint>","payload":{"args":{...}}}；
//   payload 必须恰好含一个 plain-object 的 `args` 字段。
// - RPC 错误同样返回 HTTP 200（result.ok=false），必须检查 body 而非状态码。

const CDP_PORT = Number(process.argv[2]) || 9222
const CDP_BASE = `http://127.0.0.1:${CDP_PORT}`

/** 等引擎 UI 稳定的上限。首启要跑一次 profile 初始化，慢盘上可能需要一两分钟。 */
const WAIT_TIMEOUT_MS = 180_000
/** 探测间隔：相邻两次都看到同一地址且能连通，才认为它不再漂移。 */
const POLL_MS = 1_500
/** 引擎 UI 的页面地址形态（不含 query）。 */
const ENGINE_PAGE = /^http:\/\/127\.0\.0\.1:\d+\/$/

/** 是否见过预热地址（用于超时提示）。 */
let sawPriming = false

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 读 CDP 目标列表；CDP 尚未起来（应用没启动）返回 null。 */
async function fetchTargets() {
  try {
    const res = await fetch(`${CDP_BASE}/json`, { signal: AbortSignal.timeout(2_000) })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/**
 * 该地址的引擎是否已在监听。未带会话 Cookie 时 `/` 返回 401，这同样说明
 * 服务活着——只要不是连接被拒就算就绪，故不检查状态码。
 */
async function engineResponds(url) {
  try {
    await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2_000) })
    return true
  } catch {
    return false
  }
}

/**
 * 等引擎 UI 页面出现并稳定，返回该页面目标。
 *
 * 为什么需要等待：首次启动时主进程会先跑一次"预热"引擎把 profile 初始化好，
 * 窗口先加载它的 `/?token=…`，随后该进程被停掉、换一个新端口重新启动。直接取
 * 第一个页面目标会抓到那个已关闭的预热端口（ECONNREFUSED），把一次成功的升级
 * 误判成失败。这里只认**不带 query** 的地址（带 `?token=` 的是预热端口），并要求
 * 连续两次探测到同一地址且能连通，才认为端口不再漂移。
 */
async function waitForStableEnginePage() {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  let lastUrl = null
  while (Date.now() < deadline) {
    const targets = await fetchTargets()
    if (targets !== null) {
      const pages = targets.filter((t) => t.type === 'page')
      if (pages.some((t) => t.url.includes('?token='))) sawPriming = true
      const page = pages.find((t) => ENGINE_PAGE.test(t.url))
      if (page !== undefined && lastUrl === page.url && (await engineResponds(page.url))) {
        return page
      }
      lastUrl = page === undefined ? null : page.url
    } else {
      lastUrl = null
    }
    await sleep(POLL_MS)
  }
  return null
}

const page = await waitForStableEnginePage()
if (!page) {
  console.error(`等待引擎 UI 就绪超时（CDP ${CDP_PORT}，${WAIT_TIMEOUT_MS / 1000}s）。`)
  console.error(`请确认应用已启动：npx electron . --remote-debugging-port=${CDP_PORT}`)
  if (sawPriming) {
    console.error('（窗口曾停在首启预热的 ?token= 地址上：那是初始化 profile 的一次性引擎，')
    console.error('  随后会换端口重启；若始终不出现新端口，请检查应用日志里的引擎启动错误。）')
  }
  process.exit(2)
}
const ENGINE = new URL(page.url).origin

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

let msgId = 0
const pending = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data.toString())
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
function cdp(method, params = {}) {
  return new Promise((resolve) => {
    const id = ++msgId
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

const cookies = (await cdp('Network.getCookies', { urls: [ENGINE] })).result.cookies
const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ')
ws.close()

const api = (endpoint, payload) =>
  fetch(`${ENGINE}/api/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookieHeader },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: `verify-${Math.random().toString(36).slice(2)}`,
      method: endpoint,
      payload,
    }),
  }).then(async (res) => ({ status: res.status, body: await res.text() }))

const results = []
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail?.slice(0, 200) })
}

// 1. models/catalog（0.2.3-alpha.3 起从 session/modelCatalog 迁到 models Remote 命名空间）
{
  const res = await api('models/catalog', { args: {} })
  check('models/catalog 200', res.status === 200, `${res.status} ${res.body}`)
  try {
    const parsed = JSON.parse(res.body)
    const value = parsed?.result?.value
    check('modelCatalog 有条目', !!value && (Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0), res.body)
  } catch { check('modelCatalog 可解析', false, res.body) }
}

// 2. session/list（参数名 `_request` 为保留的空请求）
{
  const res = await api('session/list', { args: { _request: {} } })
  check('session/list 200', res.status === 200, `${res.status} ${res.body}`)
}

// 3. session/create + prompt + cancel + 持久化复查
let sessionId = null
{
  const res = await api('session/create', { args: { request: {} } })
  check('session/create 200', res.status === 200, `${res.status} ${res.body}`)
  try {
    const parsed = JSON.parse(res.body)
    if (parsed?.result?.ok === false) {
      check('session/create ok', false, res.body)
    } else {
      sessionId = parsed?.result?.value?.sessionId ?? null
      check('session/create 返回 id', !!sessionId, res.body)
    }
  } catch { check('session/create 可解析', false, res.body) }
}

if (sessionId) {
  const promptRes = await api('session/prompt', { args: { request: {
    requestId: `verify-${Date.now()}`,
    sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: '回复"ok"两个字母即可，不要使用工具。' }],
  } } })
  check('prompt 已受理(accepted)', promptRes.status === 200 && promptRes.body.includes('"accepted":true'), `${promptRes.status} ${promptRes.body}`)
  const cancelRes = await api('session/cancel', { args: { request: { sessionId } } })
  check('cancel 已受理(accepted)', cancelRes.status === 200 && cancelRes.body.includes('"accepted":true'), `${cancelRes.status} ${cancelRes.body}`)
  // 持久化复查：session/list 应能列出刚创建的会话
  const listRes = await api('session/list', { args: { _request: {} } })
  check('持久化复查含新会话', listRes.body.includes(sessionId), sessionId)
}

const failed = results.filter((x) => !x.pass)
for (const x of results) console.log(`${x.pass ? 'PASS' : 'FAIL'}  ${x.name}${x.pass ? '' : ` — ${x.detail}`}`)
console.log(failed.length === 0 ? 'ALL PASS' : `${failed.length} FAILED`)
process.exit(failed.length === 0 ? 0 : 1)
