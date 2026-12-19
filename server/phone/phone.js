const form = document.querySelector('form')
const words = form.querySelector('textarea')
const picker = form.querySelector('input')
const preview = form.querySelector('img')
const choose = form.querySelector('#choose')
const remove = form.querySelector('#remove')
const save = form.querySelector('#save')
const message = document.querySelector('[role=status]')
const video = form.querySelector('video')
let media = null
let videoType = ''
let sending = false

function report(text, error = false) {
  message.classList.toggle('error', error)
  message.textContent = text
}

function update() {
  words.hidden = choose.hidden = !!media
  remove.hidden = !media
  preview.hidden = !media || !!videoType
  video.hidden = !videoType
  choose.disabled = remove.disabled = words.readOnly = sending
  save.disabled = sending || (!media && !words.value.trim())
  save.textContent = sending ? 'Saving…' : 'Save to Stash'
}

function select(file) {
  report('')
  if (media) {
    const element = videoType ? video : preview
    URL.revokeObjectURL(element.src)
    element.removeAttribute('src')
    if (videoType) video.load()
  }
  picker.value = ''
  media = null
  videoType = ''
  if (file) {
    const type = file.type || (/\.webm$/i.test(file.name) ? 'video/webm' : /\.mp4$/i.test(file.name) ? 'video/mp4' : '')
    const clip = type === 'video/mp4' || type === 'video/webm'
    if (!clip && type && !type.startsWith('image/')) report('Choose a photo or an MP4 or WebM video.', true)
    else if (file.size > (clip ? 100 : 32) * 1024 * 1024) report(clip ? 'Choose a video up to 100 MB.' : 'Choose a photo up to 32 MB.', true)
    else {
      media = file
      videoType = clip ? type : ''
      const element = clip ? video : preview
      element.src = URL.createObjectURL(file)
      remove.textContent = clip ? 'Remove video' : 'Remove photo'
      if (clip) report(file.name)
    }
  }
  update()
}

words.oninput = () => { report(''); update() }
window.addEventListener('beforeunload', event => {
  if (sending || media || words.value.trim()) {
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
  if (!media && (words.value.length > 50_000 || words.value.split('\n').length > 2_000)) {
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
        'Content-Type': media ? videoType || 'application/octet-stream' : 'text/plain;charset=UTF-8',
        ...(videoType && { 'X-Yuriful-Name': encodeURIComponent(media.name) }),
        'X-Yuriful-Capture': document.querySelector('meta[name=session]').content,
      },
      body: media || words.value,
    })
    const result = await response.text()
    if (response.ok && result === 'Saved to Stash.') {
      if (media) select(null)
      else words.value = ''
      report(result)
    } else if (!response.ok && response.headers.get('content-type')?.startsWith('text/plain')) {
      report(result, true)
    } else {
      report('Could not confirm the save. Check Stash before sending again.', true)
    }
  } catch {
    report('Connection lost. Check Stash before sending again.', true)
  } finally {
    sending = false
    update()
  }
}
update()
