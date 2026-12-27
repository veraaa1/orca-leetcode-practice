const button = document.getElementById('sync')
const status = document.getElementById('status')
const debug = document.getElementById('debug')

function setStatus(message, error = false) {
  status.textContent = message
  status.className = error ? 'error' : ''
}

button.addEventListener('click', async () => {
  button.disabled = true
  setStatus('正在读取力扣会话…')
  try {
    const cookie = await chrome.cookies.get({ url: 'https://leetcode.cn', name: 'LEETCODE_SESSION' })
    if (!cookie?.value) {
      setStatus('浏览器中还没有力扣登录。请先打开力扣并完成登录，然后再次点击。', true)
      return
    }
    await navigator.clipboard.writeText(`orca-leetcode-session:v1:${cookie.value}`)
    setStatus('已复制登录会话。请回到 Orca 点击“从剪贴板验证并登录”。')
  } catch (error) {
    setStatus(`同步失败：${error instanceof Error ? error.message : String(error)}`, true)
  } finally {
    button.disabled = false
  }
})

void chrome.storage.local.get('orcaConnectDebug').then(({ orcaConnectDebug }) => {
  if (!orcaConnectDebug) return
  const elapsed = Math.max(0, Math.round((Date.now() - orcaConnectDebug.at) / 1000))
  debug.textContent = `最近自动连接：${orcaConnectDebug.stage} · ${elapsed} 秒前`
})

void chrome.runtime.sendMessage({ type: 'ORCA_PING' }).then(
  ({ alive }) => {
    if (!debug.textContent) debug.textContent = alive ? '连接后台运行正常' : '连接后台没有响应'
  },
  () => {
    if (!debug.textContent) debug.textContent = '连接后台没有响应'
  }
)
