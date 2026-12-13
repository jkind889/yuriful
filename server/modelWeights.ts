import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

// Xenova's int8 ONNX export of facebook/dinov2-small. No image or vault path
// is involved in installation. The vault only reads the verified local file.
export const digest = '3afdc8bc63b50558d6e5770f5b799bb82455c2311183a2de43803f343a29d917'
const url = 'https://huggingface.co/Xenova/dinov2-small/resolve/c2bb04a51fab207c420665f1946016107bffc701/onnx/model_quantized.onnx'
const dir = path.join(os.homedir(), '.cache', 'yuriful')
const file = path.join(dir, 'dinov2-small-' + digest.slice(0, 12) + '.onnx')

function verified(bytes: Uint8Array) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('The image model is incomplete. Run npm run model:install again.')
  return bytes
}

export async function weights() {
  const bytes = await fs.readFile(file).catch(() => { throw Error('Install visual search with npm run model:install in the Yuriful project folder.') })
  return verified(bytes)
}

export async function install() {
  if (await weights().catch(() => null)) return file
  const response = await fetch(url, { signal:AbortSignal.timeout(240000) })
  if (!response.ok) throw Error('Model download failed (HTTP ' + response.status + ').')
  const bytes = verified(new Uint8Array(await response.arrayBuffer()))
  await fs.mkdir(dir,{recursive:true})
  const temp = file + '.' + randomUUID()
  try {
    await fs.writeFile(temp,bytes,{flag:'wx'})
    await fs.rename(temp,file)
  } finally { await fs.rm(temp,{force:true}) }
  return file
}
