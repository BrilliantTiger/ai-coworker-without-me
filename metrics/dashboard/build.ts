#!/usr/bin/env bun
// 분석 화면이 쓰는 밖의 부품 둘을 대시보드 폴더 안의 파일로 묶는다: bun metrics/dashboard/build.ts
// 결과(vendor/)는 저장소에 넣지 않는다. 대시보드를 올리기 전에 한 번 돌린다. 화면은 이 파일들을 같은 출처에서만 읽는다.
import { rmSync } from 'node:fs'

const here = new URL('.', import.meta.url).pathname
rmSync(`${here}vendor`, { recursive: true, force: true })
for (const name of ['charts', 'editor']) {
  const built = await Bun.build({ entrypoints: [`${here}src/vendor-${name}.ts`], target: 'browser', format: 'iife', minify: true, outdir: `${here}vendor`, naming: `${name}.js` })
  if (!built.success) {
    for (const log of built.logs) console.error(log)
    process.exit(1)
  }
  console.log(`built vendor/${name}.js (${Math.round(built.outputs[0]!.size / 1024)} KiB)`)
}
