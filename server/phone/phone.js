const form = document.querySelector('form')
const words = form.querySelector('textarea')
const picker = form.querySelector('input')
const preview = form.querySelector('img')
const choose = form.querySelector('#choose')
const remove = form.querySelector('#remove')
const save = form.querySelector('#save')
const message = document.querySelector('[role=status]')
let photo = null
let sending = false

function report(text, error = false) {
  message.classList.toggle('error', error)
  message.textContent = text
}

function update() {
  words.hidden = choose.hidden = !!photo
  remove.hidden = preview.hidden = !photo
  choose.disabled = remove.disabled = words.readOnly = sending
  save.disabled = sending || (!photo && !words.value.trim())
  save.textContent = sending ? 'Saving…' : 'Save to Inbox'
}

function select(file) {
  report('')
  if (photo) URL.revokeObjectURL(preview.src)
  preview.removeAttribute('src')
  picker.value = ''
  photo = null
  if (file && file.size > 32 * 1024 * 1024) report('Choose a photo up to 32 MB.', true)
  else if (file) {
    photo = file
    preview.src = URL.createObjectURL(file)
  }
  update()
}

words.oninput = () => { report(''); update() }
window.addEventListener('beforeunload', event => {
  if (sending || photo || words.value.trim()) {
    event.preventDefault()
    event.returnValue = true
  }
})
choose.onclick = () => picker.click()
picker.onchange = () => { if (!sending) select(picker.files[0]) }
remove.onclick = () => select(null)
form.onsubmit = async event => {
  event.preventDefault()
  if (save.disabled) return
  if (!photo && (words.value.length > 50_000 || words.value.split('\n').length > 2_000)) {
    report('Shorten the text to 50,000 characters and 2,000 lines or fewer.', true)
    return
  }
  sending = true
  update()
  report('')
  try {
    const response = await fetch('/capture', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': photo ? 'application/octet-stream' : 'text/plain;charset=UTF-8',
        'X-Yuriful-Capture': document.querySelector('meta[name=session]').content,
      },
      body: photo || words.value,
    })
    const result = await response.text()
    if (response.ok && result === 'Saved to Inbox.') {
      if (photo) select(null)
      else words.value = ''
      report(result)
    } else if (!response.ok && response.headers.get('content-type')?.startsWith('text/plain')) {
      report(result, true)
    } else {
      report('Could not confirm the save. Check Inbox before sending again.', true)
    }
  } catch {
    report('Connection lost. Check Inbox before sending again.', true)
  } finally {
    sending = false
    update()
  }
}
update()
