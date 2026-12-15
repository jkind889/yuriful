// Explicit setup and offline CPU smoke benchmark. Never use a person's vault.
import { runnerImport } from 'vite'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir, cpus } from 'node:os'
import path from 'node:path'
import { createCanvas } from '@napi-rs/canvas'

if (process.argv[2] === 'install') {
  const { module: { install } } = await runnerImport('./server/modelWeights.ts')
  console.log('Verified', await install())
} else {
  const { module: { model, embedding, similarity } } = await runnerImport('./server/vision.ts')
  const dir = await mkdtemp(path.join(tmpdir(), 'yuriful-vision-'))
  try {
    await mkdir(path.join(dir,'assets'))
    const names = []
    // All designs share a palette. Vary the composition, then change the
    // resolution, translation and compression of each query.
    for (let i = 0; i < 12; i++) {
      for (const variant of [false, true]) {
        const size = variant ? 320 : 512
        const canvas = createCanvas(size,size)
        const ctx = canvas.getContext('2d')
        ctx.scale(size/512,size/512)
        ctx.fillStyle = '#f1e8d3'
        ctx.fillRect(0,0,512,512)
        ctx.translate(variant ? 249 : 256,variant ? 266 : 256)
        ctx.rotate((i%4) * .51)
        for (let k=0; k<7; k++) {
          ctx.fillStyle = k%2 ? '#132f38' : '#eb502d'
          if (i<4) ctx.fillRect(-196, -200+k*61, 392, 37)
          else if (i<8) {
            ctx.beginPath()
            ctx.ellipse(0,0,202-27*k,113-14*k,0,0,Math.PI*2)
            ctx.fill()
          } else {
            ctx.rotate(.51)
            ctx.fillRect(12,-22,194,55)
          }
        }
        const name = i + (variant ? '.jpeg' : '.png')
        names.push(name)
        await writeFile(path.join(dir,'assets',name), await canvas.encode(variant?'jpeg':'png',75))
      }
    }
    const start = performance.now()
    await model()
    const loaded = performance.now()
    const index = () => Promise.all(names.map(name=>embedding(dir,name)))
    const cold = await index()
    const built = performance.now()
    const hot = await index()
    const read = performance.now()
    let hits=0
    for(let i=1;i<hot.length;i+=2) {
      const ranked = cold.map((v,j)=>({j,score:similarity(v,hot[i])})).filter(({j})=>j%2===0).sort((a,b)=>b.score-a.score)
      if(ranked[0].j===i-1) hits++
    }
    console.log({cpu:cpus()[0].model, sessionMs:Math.round(loaded-start), images:names.length, firstIndexMs:Math.round(built-loaded), cachedIndexMs:Math.round(read-built), topMatches:hits, queries:12})
    if(hits<10) throw Error('Too few paired designs matched.')
  } finally { await rm(dir, {recursive:true,force:true}) }
}
