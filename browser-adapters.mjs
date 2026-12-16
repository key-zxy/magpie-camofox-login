// Browser control only: open an opaque handoff ticket and close the tab we started.
function endpoint(input) {
  const url = new URL(input)
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')))
    throw Error('Browser endpoint must be a dedicated HTTPS origin or a loopback tunnel')
  return url
}
const options = (method) => ({method, redirect: 'error', signal: AbortSignal.timeout(20000)})
function validTab(id) {
  if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw Error('Invalid browser tab id')
  return id
}
export function browserAdapter(config, sessionKey) {
  const name = config.browser || 'camofox'
  if (name === 'chrome') {
    const api = endpoint(config.chromeApi || 'http://127.0.0.1:9222')
    if (api.hostname !== '127.0.0.1') throw Error('Chrome DevTools must use an authenticated tunnel terminating on 127.0.0.1')
    return {name, api,
      async open(url) {
        const r = await fetch(new URL('/json/new?' + encodeURIComponent(url), api), options('PUT'))
        if (!r.ok) throw Error('Chrome did not create a tab')
        return validTab((await r.json()).id)
      },
      async close(id) {
        const r = await fetch(new URL('/json/close/' + validTab(id), api), options('GET'))
        if (!r.ok && r.status !== 404) throw Error('Chrome did not close the tab')
      }
    }
  }
  if (name !== 'camofox') throw Error('Unsupported browser backend')
  const api = endpoint(config.api || 'http://127.0.0.1:9377')
  const userId = config.userId || 'magpie'
  function request(path, method, body) {
    const key = process.env.MAGPIE_CAMOFOX_KEY
    return fetch(new URL(path, api), {...options(method),
      headers: {'Content-Type': 'application/json', ...(key ? {Authorization: 'Bearer '+key} : {})},
      body: JSON.stringify(body)})
  }
  return {name, api,
    async open(url) {
      const r = await request('/tabs', 'POST', {userId, sessionKey, url})
      if (!r.ok) throw Error('Camofox did not create a tab')
      return validTab((await r.json()).tabId)
    },
    async close(id) {
      const r = await request('/tabs/'+encodeURIComponent(validTab(id))+'?userId='+encodeURIComponent(userId), 'DELETE')
      if (!r.ok && r.status !== 404) throw Error('Camofox did not close the tab')
    }
  }
}
