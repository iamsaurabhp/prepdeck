(() => {
  if (window.top !== window) return
  const target = "https://quiz-study.iamsaurabhp-work.workers.dev"
  const directory = new URL('.', location.href).href
  try {
    const prefix = 'prepdeck:auth:' + target + ':' + directory + ':'
    sessionStorage.removeItem(prefix + 'token')
    sessionStorage.removeItem(prefix + 'verifier')
  } catch {}
  const route = ['#student','#students','#admin','#owner'].includes(location.hash) ? location.hash : '#owner'
  location.replace(target + '/' + route)
})()
