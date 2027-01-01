import { adminSignIn, signIn, passwordProof, storageScope } from './transport.js'
import { json, flush } from './data.js'
import { e, icon, confirm, toast } from './ui.js'

const nextKey = () => 'prepdeck:account:' + storageScope()
const accountRoute = () => location.hash === '#admin'
export function openAccount() {
  const next = accountRoute() || sessionStorage.getItem(nextKey()) === 'settings'
  sessionStorage.removeItem(nextKey())
  if (accountRoute()) history.replaceState(null, '', location.pathname)
  return next
}
async function verifyOwner() {
  await flush()
  sessionStorage.setItem(nextKey(), 'settings')
  await signIn()
}
const feedback = (root, message, ok = false) => {
  const el = root.querySelector('[role=status]')
  el.textContent = message
  el.classList.toggle('account-ok', ok)
}
const github = `<svg viewBox="0 0 24 24" class="icon" fill="currentColor" aria-hidden="true"><path d="M12 .7A11.6 11.6 0 0 0 8.3 23.3c.6.1.8-.3.8-.6v-2.2c-3.2.7-3.9-1.3-3.9-1.3-.5-1.3-1.3-1.7-1.3-1.7-1.1-.8.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.7 2.7 1.2 3.3.9.1-.7.4-1.2.7-1.5-2.6-.3-5.3-1.3-5.3-5.8 0-1.3.5-2.3 1.2-3.2-.1-.3-.5-1.5.2-3.1 0 0 .9-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.8.9 1.3 1.9 1.3 3.2 0 4.5-2.7 5.5-5.3 5.8.4.4.8 1.1.8 2.2v3.1c0 .3.2.7.8.6A11.6 11.6 0 0 0 12 .7Z"/></svg>`
const userField = (value = '', setup = false) => `<label class="field">Username
  <input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="40"
    pattern="[A-Za-z0-9._\\-]{3,40}" title="Use 3 to 40 letters, numbers, periods, underscores or hyphens" required value="${e(value)}">
  ${setup ? '<small>Use 3–40 letters, numbers, periods, underscores or hyphens.</small>' : ''}</label>`
function passwordField(label, name, setup) {
  return `<div class="field"><label for="account-${name}">${label}</label><div class="pass-wrap">
    <input id="account-${name}" name="${name}" type="password" required maxlength="256"
      ${setup ? 'autocomplete="new-password" minlength="15"' : 'autocomplete="current-password"'}>
    <button type="button" class="pass-toggle" aria-controls="account-${name}" aria-label="Show ${label.toLowerCase()}">Show</button>
    </div></div>`
}
function toggles(root) {
  for (const button of root.querySelectorAll('.pass-toggle')) button.onclick = () => {
    const input = button.previousElementSibling
    const show = input.type === 'password'
    input.type = show ? 'text' : 'password'
    button.textContent = show ? 'Hide' : 'Show'
    button.setAttribute('aria-label', button.textContent + ' ' + input.labels[0].textContent.toLowerCase())
  }
}
export async function loginScreen(root, configured, error) {
  const setup = accountRoute() || sessionStorage.getItem(nextKey()) === 'settings'
  if (setup) sessionStorage.setItem(nextKey(), 'settings')
  const embedded = window.top !== window
  root.innerHTML = `<div class="welcome"><section class="entry" aria-label="Prepdeck sign-in">
    <div class="entry-art">
      <div class="entry-logo"><img src="./mark.svg" width="38" height="38" alt="">Prepdeck</div>
      <img src="./hero.svg" alt="" class="deck-art">
      <div class="entry-note"><h2>Make every question count.</h2>
      <p>Practice by topic, take a timed mock exam and revisit the questions you missed.</p></div>
    </div>
    <div class="entry-body"><div><h1>${setup ? 'Admin sign-in' : 'Welcome back'}</h1>
      <p class="muted">${setup ? 'Verify your GitHub account to manage your password.' : 'Sign in to your private study library.'}</p></div>
      <p class="account-status" role="status">${e(error)}</p>
      <div class="password-entry" hidden></div>
      ${embedded ? '<a class="btn primary" href="./" target="_blank" rel="noopener">Open Prepdeck in a new tab</a>'
        : configured ? `<button class="btn primary" id="owner-login">${github} Sign in with GitHub</button>`
        : '<p>Owner sign-in is unavailable.</p>'}
      <div class="entry-help muted"></div>
    </div></section></div>`
  if (!configured || embedded) return
  const owner = root.querySelector('#owner-login')
  owner.onclick = async () => {
    try { await signIn() } catch (err) { feedback(root, err.message) }
  }
  if (setup) return
  const help = root.querySelector('.entry-help')
  try {
    const { salt } = await json('/api/admin')
    if (!salt) {
      help.innerHTML = 'To add a username and password, open <b>Settings → Admin sign-in</b> after signing in.'
      return
    }
    const part = root.querySelector('.password-entry')
    part.innerHTML = `<form method="post" class="stack">${userField()}${passwordField('Password', 'password', false)}
      <button type="submit" class="btn primary">Sign in ${icon('arrow')}</button></form><div class="divider">or</div>`
    part.hidden = false
    owner.classList.remove('primary')
    help.textContent = 'Forgot your password? Sign in with GitHub to reset it in Settings.'
    toggles(part)
    const form = part.querySelector('form')
    const submit = form.querySelector('[type=submit]')
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled) return
      submit.disabled = owner.disabled = true
      submit.textContent = 'Signing in…'
      feedback(root, '')
      try {
        const current = await json('/api/admin')
        await adminSignIn(form.elements.username.value, form.elements.password.value, current.salt)
      } catch (err) {
        feedback(root, err.message)
        form.elements.password.focus()
        submit.disabled = owner.disabled = false
        submit.textContent = 'Sign in'
      } finally { form.elements.password.value = '' }
    }
  } catch {
    help.textContent = 'Password sign-in is temporarily unavailable. You can still use GitHub.'
  }
}

const save = body => json('/api/admin', { method:'PUT', headers:{ 'Content-Type':'application/json' },
  body:JSON.stringify(body), redirect:'error' })
export async function adminPanel(panel, scroll = false, success = '') {
  panel.innerHTML = '<h2>Admin sign-in</h2><p class="muted">Checking sign-in options…</p>'
  if (scroll) requestAnimationFrame(() => panel.scrollIntoView({ block:'center' }))
  try {
    const { username, canManage } = await json('/api/admin')
    const label = username ? 'Change password' : 'Set up password'
    panel.innerHTML = `<div class="account-heading"><h2>Admin sign-in</h2><span>${username ? 'Enabled' : 'GitHub only'}</span></div>
      <p>${username ? `Sign in as <b>${e(username)}</b> or use your GitHub account. Both open the same library and history.`
        : 'Add a username and password for this account. You can always sign in with GitHub to recover access.'}</p>
      <p role="status" class="account-status"></p>
      ${canManage ? `<div class="actions"><button class="btn" id="edit-admin" aria-expanded="false">${label}</button>
        ${username ? '<button class="btn ghost" id="disable-admin">Disable password</button>' : ''}</div>
        <form class="stack" method="post" hidden>${userField(username || 'admin', true)}
        <div class="grid2">${passwordField('New password', 'password', true)}${passwordField('Confirm password', 'repeat', true)}</div>
        <small>Use at least 15 characters. Choose a password you don’t use elsewhere. Saving signs out other password sessions.</small>
        <div class="actions"><button class="btn primary" type="submit">Save password</button>
        <button class="btn" type="button" id="cancel-admin">Cancel</button></div></form>`
      : `<div><button class="btn" id="verify-admin">${github} Verify with GitHub</button></div>
      <small>Verify your GitHub account to set, change or disable the password.</small>`}`
    const verify = panel.querySelector('#verify-admin')
    if (success) feedback(panel, success, true)
    if (verify) {
      verify.onclick = () => verifyOwner().catch(err => feedback(panel, err.message))
      return
    }
    const form = panel.querySelector('form')
    const edit = panel.querySelector('#edit-admin')
    toggles(panel)
    edit.onclick = () => {
      edit.parentElement.hidden = true
      form.hidden = false
      feedback(panel, '')
      form.elements.username.focus()
    }
    panel.querySelector('#cancel-admin').onclick = () => adminPanel(panel)
    const disable = panel.querySelector('#disable-admin')
    if (disable) disable.onclick = async () => {
      if (!await confirm('Disable password sign-in?', 'Password sessions will end. You can still sign in with GitHub.', 'Disable')) return
      try { await save({disable:true}); await adminPanel(panel, false, 'Password sign-in disabled.') }
      catch (err) { await adminPanel(panel); feedback(panel, err.message) }
    }
    form.onsubmit = async event => {
      event.preventDefault()
      const submit = form.querySelector('[type=submit]')
      if (submit.disabled) return
      const {username, password, repeat} = form.elements
      if (Array.from(password.value.trim()).length < 15) return feedback(panel, 'Use at least 15 characters in your password.')
      if (password.value !== repeat.value) return feedback(panel, 'The passwords do not match.')
      const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
      submit.disabled = true
      form.querySelector('#cancel-admin').disabled = true
      try {
        const proof = await passwordProof(password.value, salt)
        await save({username:username.value.trim(), salt, proof})
        await adminPanel(panel, false, 'Password saved. You can now sign in with either method.')
        toast('Admin sign-in updated')
      } catch (err) {
        await adminPanel(panel)
        feedback(panel, err.message)
      } finally { form.reset() }
    }
  } catch {
    panel.innerHTML = '<h2>Admin sign-in</h2><p role="status">Couldn’t load sign-in options. Try again in a moment.</p><div><button class="btn">Retry</button></div>'
    panel.querySelector('button').onclick = () => adminPanel(panel)
  }
}
