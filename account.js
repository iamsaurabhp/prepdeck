import {
  adminSignIn, signIn, passwordProof, storageScope, split, studentLink, studentSignIn,
  takeInvite, inspectInvite, acceptInvite
} from './transport.js'
import { json, flush } from './data.js'
import { e, icon, confirm, toast, busyButton, inlineLoading } from './ui.js'

const nextKey = () => 'prepdeck:account:' + storageScope()
const accountRoute = () => location.hash === '#admin'
export function openAccount() {
  const next = location.hash !== '#student' && (accountRoute() || sessionStorage.getItem(nextKey()) === 'settings')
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
  const el = root.querySelector('.account-status') || root.querySelector('[role=status]')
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
    <input id="account-${name}" name="${name}" type="password" required maxlength="256" autocapitalize="none" spellcheck="false"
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
function entry(root, heading, detail, controls, error = '') {
  root.innerHTML = `<div class="welcome"><section class="entry" aria-label="Prepdeck sign-in">
    <div class="entry-logo"><img src="./mark.svg" width="32" height="32" alt="">Prepdeck</div>
    <div class="entry-body"><div><h1>${e(heading)}</h1>${detail ? `<p class="muted">${e(detail)}</p>` : ''}</div>
      <p class="account-status" role="status">${e(error)}</p>
      ${controls}
    </div></section></div>`
}

const returnLink = '<a class="btn" href="./">Back to Prepdeck</a>'
export async function prepareInvite(root) {
  try {
    const token = takeInvite()
    if (!token) return false
    sessionStorage.removeItem(nextKey())
    entry(root, 'Student invitation', '', inlineLoading('Checking your invitation…'))
    const { username } = await inspectInvite(token)
    entry(root, 'Set your password', '', `
      <form method="post" class="stack">
        <label class="field">Student username<input name="username" autocomplete="username" readonly value="${e(username)}"></label>
        ${passwordField('New password', 'password', true)}
        ${passwordField('Confirm password', 'repeat', true)}
        <small>Use a unique password with 15–256 characters.</small>
        <button type="submit" class="btn primary">Save password and sign in ${icon('arrow')}</button>
      </form>
      <p class="entry-help muted">Only you and your admin can see your results.</p>
      <a href="./" class="entry-cancel">Cancel</a>`)
    toggles(root)
    const form = root.querySelector('form')
    const submit = form.querySelector('[type=submit]')
    form.onsubmit = async event => {
      event.preventDefault()
      if (submit.disabled) return
      const {password, repeat} = form.elements
      if (password.value !== repeat.value) {
        feedback(root, 'The passwords do not match.')
        repeat.focus()
        return
      }
      const restore = busyButton(submit, 'Signing in…')
      feedback(root, '')
      try {
        await acceptInvite(token, password.value)
      } catch (err) {
        feedback(root, err.message)
        restore()
        password.focus()
      } finally { password.value = repeat.value = '' }
    }
  } catch (err) {
    entry(root, 'Student invitation', 'We couldn’t open this invitation.', returnLink, err.message)
  }
  return true
}

function passwordLogin(root, student) {
  const part = root.querySelector('.password-entry')
  part.innerHTML = `<form method="post" class="stack">${userField()}${passwordField('Password', 'password', false)}
    <button type="submit" class="btn primary">${student ? 'Student sign-in' : 'Admin sign-in'} ${icon('arrow')}</button>
    </form>${student ? '' : '<div class="divider">or</div>'}`
  part.hidden = false
  toggles(part)
  const form = part.querySelector('form')
  const submit = form.querySelector('[type=submit]')
  const controls = root.querySelectorAll('[data-mode], #owner-login')
  form.onsubmit = async event => {
    event.preventDefault()
    if (submit.disabled) return
    const { username, password } = form.elements
    const restore = busyButton(submit, 'Signing in…')
    for (const control of controls) control.disabled = true
    feedback(root, '')
    try {
      if (student) {
        sessionStorage.removeItem(nextKey())
        await studentSignIn(username.value, password.value)
      } else {
        const current = await json('/api/admin')
        await adminSignIn(username.value, password.value, current.salt)
      }
    } catch (err) {
      feedback(root, err.message)
      restore()
      for (const control of controls) control.disabled = false
      password.focus()
    } finally { password.value = '' }
  }
}

export async function loginScreen(root, configured, error) {
  if (window.top !== window) {
    entry(root, 'Welcome back', 'Sign in to your study library.', '<a class="btn primary" href="./" target="_blank" rel="noopener">Open Prepdeck in a new tab</a>')
    return
  }
  if (!configured) {
    entry(root, 'Welcome back', 'Sign-in is temporarily unavailable.', '<a class="btn" href="./">Try again</a>', error)
    return
  }
  const pages = split()
  const setup = accountRoute()
  if (setup) sessionStorage.setItem(nextKey(), 'settings')
  else sessionStorage.removeItem(nextKey())
  const studentButton = `<a class="btn primary" href="${e(studentLink())}" rel="noreferrer">Student sign-in ${icon('arrow')}</a>`
  entry(root, setup ? 'Admin sign-in' : 'Sign in',
    setup ? 'Verify your GitHub account to manage your password.' : '', `
    ${setup ? '' : `<div class="account-mode" role="group" aria-label="Choose account type">
      <button type="button" data-mode="student">Student</button>
      <button type="button" data-mode="admin">Admin</button></div>`}
    <div class="password-entry" hidden></div>
    <button class="btn primary" id="owner-login">${github} Sign in with GitHub</button>
    <div class="entry-help muted"></div>`, error)
  const owner = root.querySelector('#owner-login')
  const help = root.querySelector('.entry-help')
  const part = root.querySelector('.password-entry')
  const buttons = root.querySelectorAll('[data-mode]')
  owner.onclick = async () => {
    const restore = busyButton(owner, 'Opening GitHub…')
    try { await signIn() }
    catch (err) { feedback(root, err.message) }
    finally { restore() }
  }
  if (setup) return
  let selected, selection = 0
  async function select(mode) {
    if (mode === selected) return
    const request = ++selection
    if (selected) feedback(root, '')
    selected = mode
    for (const button of buttons) {
      const active = button.dataset.mode === mode
      button.classList.toggle('active', active)
      button.setAttribute('aria-pressed', String(active))
    }
    const student = mode === 'student'
    part.hidden = true
    part.replaceChildren()
    owner.hidden = student
    owner.classList.add('primary')
    help.textContent = ''
    if (student) {
      if (pages) {
        part.innerHTML = studentButton
        part.hidden = false
        help.textContent = 'Continue to the private study site to enter your username and password. New students need an invitation from the admin.'
      } else {
        passwordLogin(root, true)
        help.textContent = 'New here? Open your invitation link. For a password reset, ask your admin for a new link.'
      }
      return
    }
    help.innerHTML = inlineLoading('Checking sign-in options…')
    try {
      const { salt } = await json('/api/admin')
      if (request !== selection) return
      if (!salt) {
        help.innerHTML = 'To add a username and password, open <b>Settings → Admin sign-in</b> after signing in.'
        return
      }
      passwordLogin(root, false)
      owner.classList.remove('primary')
      help.textContent = 'Forgot your password? Use GitHub to sign in, then reset it in Settings.'
    } catch {
      if (request === selection) help.textContent = 'Password sign-in is temporarily unavailable. You can still use GitHub.'
    }
  }
  for (const button of buttons) button.onclick = () => select(button.dataset.mode)
  const ownerRoute = ['#owner','#students'].includes(location.hash)
  await select(location.hash === '#student' || (!ownerRoute && !pages && !error) ? 'student' : 'admin')
}

const save = body => json('/api/admin', { method:'PUT', headers:{ 'Content-Type':'application/json' },
  body:JSON.stringify(body), redirect:'error' })
export async function adminPanel(panel, scroll = false, success = '') {
  panel.innerHTML = '<h2>Admin sign-in</h2>' + inlineLoading('Checking sign-in options…')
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
        <form class="stack" method="post" id="admin-editor" hidden>${userField(username || 'admin', true)}
        <div class="grid2">${passwordField('New password', 'password', true)}${passwordField('Confirm password', 'repeat', true)}</div>
        <small>Use at least 15 characters. Choose a password you don’t use elsewhere. Saving signs out other password sessions.</small>
        <div class="actions"><button class="btn primary" type="submit">Save password</button>
        <button class="btn" type="button" id="cancel-admin">Cancel</button></div></form>`
      : `<div><button class="btn" id="verify-admin">${github} Verify with GitHub</button></div>
      <small>Verify your GitHub account to set, change or disable the password.</small>`}`
    const verify = panel.querySelector('#verify-admin')
    if (success) feedback(panel, success, true)
    if (verify) {
      verify.onclick = async () => {
        const restore = busyButton(verify, 'Opening GitHub…')
        try { await verifyOwner() }
        catch (err) { feedback(panel, err.message) }
        finally { restore() }
      }
      return
    }
    const form = panel.querySelector('form')
    const edit = panel.querySelector('#edit-admin')
    edit.setAttribute('aria-controls', 'admin-editor')
    toggles(panel)
    edit.onclick = () => {
      edit.setAttribute('aria-expanded','true')
      edit.parentElement.hidden = true
      form.hidden = false
      feedback(panel, '')
      form.elements.username.focus()
    }
    panel.querySelector('#cancel-admin').onclick = () => {
      form.reset()
      for (const toggle of form.querySelectorAll('.pass-toggle')) {
        if (toggle.previousElementSibling.type === 'text') toggle.click()
      }
      form.hidden = true
      edit.parentElement.hidden = false
      edit.setAttribute('aria-expanded','false')
      feedback(panel,'')
      edit.focus()
    }
    const disable = panel.querySelector('#disable-admin')
    if (disable) disable.onclick = async () => {
      if (!await confirm('Disable password sign-in?', 'Password sessions will end. You can still sign in with GitHub.', 'Disable')) return
      const restore = busyButton(disable, 'Disabling…')
      edit.disabled = true
      try { await save({disable:true}); await adminPanel(panel, false, 'Password sign-in disabled.') }
      catch (err) { await adminPanel(panel); feedback(panel, err.message) }
      finally { restore(); edit.disabled = false }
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
      const restore = busyButton(submit, 'Saving password…')
      form.querySelector('#cancel-admin').disabled = true
      try {
        const proof = await passwordProof(password.value, salt)
        await save({username:username.value.trim(), salt, proof})
        await adminPanel(panel, false, 'Password saved. You can now sign in with either method.')
        toast('Admin sign-in updated')
      } catch (err) {
        await adminPanel(panel)
        feedback(panel, err.message)
      } finally { restore(); form.reset() }
    }
  } catch {
    panel.innerHTML = '<h2>Admin sign-in</h2><p role="status">Couldn’t load sign-in options. Try again in a moment.</p><div><button class="btn">Retry</button></div>'
    panel.querySelector('button').onclick = () => adminPanel(panel)
  }
}
