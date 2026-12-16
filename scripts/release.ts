#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KIND_NOTE, KINDS, kindOf, nextVersion } from './version'

// 릴리스: bun run release fix|minor|major [--notes-file 노트.md]   (또는 bun run release 0.5.0 처럼 판을 직접)
// 판 번호는 major.minor.fix 다. 규칙은 scripts/version.ts 에 있다.
// 다섯 매니페스트의 판 번호를 맞추고 서버를 plugin/coworker.js 로 다시 묶은 뒤, Release 커밋과 태그(v0.2.0)를 만들어 올린다.
// 태그의 글이 릴리스 노트다. 게시는 CI 가 한다(.github/workflows/release.yml): 태그가 올라가면 러너가 ci.yml 의 검사를 모두 돌리고,
// 통과하면 coworker.js 를 붙인 GitHub 릴리스를 만들고 release 브랜치를 그 커밋으로 옮긴다.
// 플러그인을 깐 사람과 디렉터리는 release 브랜치를 따라간다. main 에 올린 것은 릴리스해야 나간다.
// Claude Code 는 plugin.json 의 version 이 바뀌어야 업데이트로 본다. 그래서 릴리스마다 판을 올린다.

const root = join(import.meta.dir, '..')
const MANIFESTS = [
  'package.json',
  'plugin/.claude-plugin/plugin.json',
  'plugin/.codex-plugin/plugin.json',
  'plugin/.antigravity-plugin/plugin.json',
  'directory/.claude-plugin/plugin.json',
]
const BUNDLE = 'plugin/coworker.js'
const SEMVER = /^\d+\.\d+\.\d+$/

function run(cmd: string[], quiet = false): string {
  const p = Bun.spawnSync(cmd, { cwd: root, stdout: 'pipe', stderr: quiet ? 'pipe' : 'inherit' })
  if (!p.success) throw new Error(`${cmd.join(' ')} failed${quiet ? `: ${p.stderr.toString().trim()}` : ''}`)
  return p.stdout.toString().trim()
}

const versionOf = (file: string) => (JSON.parse(readFileSync(join(root, file), 'utf8')) as { version?: string }).version

// 판 번호만 바꾸고 나머지 줄 모양은 그대로 둔다.
function setVersion(file: string, version: string) {
  const path = join(root, file)
  const text = readFileSync(path, 'utf8')
  const next = text.replace(/("version":\s*")[^"]*(")/, `$1${version}$2`)
  if (next === text && versionOf(file) !== version) throw new Error(`${file} has no "version" field`)
  writeFileSync(path, next)
}

const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return x![i]! > y![i]!
  return false
}

const asked = process.argv[2] ?? ''
const notesAt = process.argv.indexOf('--notes-file')
const notesFile = notesAt > 0 ? process.argv[notesAt + 1] : undefined
if (!(asked in KINDS) && !SEMVER.test(asked)) throw new Error('usage: bun run release fix|minor|major (or an exact major.minor.fix, like 0.5.0)')

if (run(['git', 'branch', '--show-current']) !== 'main') throw new Error('release from main')
if (run(['git', 'status', '--porcelain'])) throw new Error('commit or stash your changes first')
run(['git', 'fetch', '-q', 'origin', '--tags'])
if (run(['git', 'rev-parse', 'HEAD']) !== run(['git', 'rev-parse', 'origin/main'])) throw new Error('main is not the same as origin/main; pull or push first')

const current = MANIFESTS.map(versionOf)
const latestTag = run(['git', 'tag', '-l', 'v*', '--sort=-v:refname']).split('\n')[0] || undefined
const released = latestTag?.slice(1)
const version = asked in KINDS ? nextVersion(released ?? versionOf('package.json') ?? '0.0.0', KINDS[asked]!) : asked
const tag = `v${version}`
if (run(['git', 'tag', '-l', tag])) throw new Error(`${tag} already exists`)
// 아직 릴리스한 적이 없으면 지금 매니페스트의 판 그대로 첫 릴리스를 할 수 있다.
if (released ? !newer(version, released) : current.some(v => v && newer(v, version)))
  throw new Error(`${version} must be newer than ${released ?? current.join(', ')}`)

for (const file of MANIFESTS) setVersion(file, version)
// 서버가 알리는 판 번호도 package.json 에서 가져오므로, 판을 바꾼 뒤에 묶는다.
// 시험, 타입 검사, claude plugin validate, mod 시험은 CI 가 돌린다(ci.yml). 실패하면 릴리스가 게시되지 않는다.
run(['bun', 'run', 'build'])

const changed = run(['git', 'status', '--porcelain'])
if (changed) {
  run(['git', 'add', ...MANIFESTS, BUNDLE])
  run(['git', 'commit', '-q', '-m', `Release ${tag}`])
}
// 노트 파일이 없으면 지난 릴리스 뒤의 커밋 제목을 적는다. 노트는 태그의 글로 실려 가고, CI 가 릴리스 노트로 쓴다.
const body = notesFile
  ? readFileSync(notesFile, 'utf8').trim()
  : run(['git', 'log', '--format=- %s', ...(latestTag ? [`${latestTag}..HEAD`] : ['-n', '20'])])
const kind = released ? kindOf(released, version) : undefined
const notes = kind ? `${KIND_NOTE[kind]}\n\n${body}` : body
run(['git', 'tag', '-a', tag, '--cleanup=verbatim', '-m', notes || `Release ${tag}`])
run(['git', 'push', '-q', 'origin', 'main', tag])
const repo = run(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], true)
console.log(`pushed ${tag} (${run(['git', 'rev-parse', '--short', 'HEAD'])}). CI publishes it when its checks pass: https://github.com/${repo}/actions/workflows/release.yml`)
