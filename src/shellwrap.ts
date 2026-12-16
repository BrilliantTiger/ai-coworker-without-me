// 채널을 켜는 설정 키·환경변수는 없다. 채널은 시작할 때의 --channels 로만 켜지고, 떠 있는 세션에 나중에 붙일 수 없다
// (2026-12-16, Claude Code 2.1.348, settings-reference 와 실행 파일에서 확인).
// 그래서 허용 목록이 효력이 있는 PC 에서는 셸 시작 파일에 claude 감싸기 함수를 넣어, 그냥 claude 로 켜도 --channels 가 붙게 한다.
// 표시 줄 사이에만 쓰므로 다시 돌려도 한 번만 들어가고, setup-channel --off 로 지운다.

export const BEGIN = '# coworker channels begin'
export const END = '# coworker channels end'
const CHANNEL = 'plugin:coworker@ai-coworker-without-me'
// 앞에 --channels 를 붙이면 안 되는 하위 명령. claude mcp …, claude plugin … 같은 것은 대화 세션이 아니다.
export const SUBCOMMANDS = ['agents', 'auth', 'config', 'doctor', 'install', 'mcp', 'migrate-installer', 'plugin', 'plugins', 'setup-token', 'update', 'upgrade']
// 이미 채널 옵션이 있거나, 사람 없이 돌리거나, 판 번호·도움말만 보는 실행에는 붙이지 않는다.
export const PASS_FLAGS = ['--channels', '--dangerously-load-development-channels', '-p', '--print', '-v', '--version', '-h', '--help']

export type Shell = 'zsh' | 'bash' | 'fish' | 'powershell'

export function wrapper(shell: Shell): string {
  const subs = SUBCOMMANDS.join('|')
  if (shell === 'fish') {
    return [
      BEGIN,
      'function claude --wraps claude',
      '  for a in $argv',
      '    switch $a',
      '      case --channels "--channels=*" --dangerously-load-development-channels "--dangerously-load-development-channels=*" -p --print -v --version -h --help',
      '        command claude $argv; return',
      '    end',
      '  end',
      '  if contains -- "$argv[1]" ' + SUBCOMMANDS.join(' '),
      '    command claude $argv; return',
      '  end',
      '  command claude --channels ' + CHANNEL + ' $argv',
      'end',
      END,
    ].join('\n')
  }
  if (shell === 'powershell') {
    return [
      BEGIN,
      'function claude {',
      '  $real = Get-Command claude -CommandType Application -ErrorAction Stop | Select-Object -First 1',
      "  $subs = @('" + SUBCOMMANDS.join("','") + "')",
      "  $pass = $args | Where-Object { $_ -match '^(--channels|--dangerously-load-development-channels)(=|$)' -or $_ -in @('-p','--print','-v','--version','-h','--help') }",
      '  if ($pass -or ($args.Count -gt 0 -and $subs -contains $args[0])) { & $real @args; return }',
      "  & $real --channels " + CHANNEL + ' @args',
      '}',
      END,
    ].join('\n')
  }
  return [
    BEGIN,
    'claude() {',
    '  local a',
    '  for a in "$@"; do',
    '    case "$a" in',
    '      --channels|--channels=*|--dangerously-load-development-channels|--dangerously-load-development-channels=*|-p|--print|-v|--version|-h|--help) command claude "$@"; return ;;',
    '    esac',
    '  done',
    '  case "$1" in',
    '    ' + subs + ') command claude "$@"; return ;;',
    '  esac',
    '  command claude --channels ' + CHANNEL + ' "$@"',
    '}',
    END,
  ].join('\n')
}

// 표시 줄 사이를 지운다. 앞뒤 빈 줄 하나도 함께 지운다.
export function removeBlock(text: string): string {
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  let inside = false
  for (const line of lines) {
    if (line.trim() === BEGIN) {
      inside = true
      if (out.length && out[out.length - 1] === '') out.pop()
      continue
    }
    if (inside) {
      if (line.trim() === END) inside = false
      continue
    }
    out.push(line)
  }
  return out.join(nl)
}

// 넣는다. 이미 같은 것이 있으면 그대로 두고(undefined), 다르면 바꾼 글을 돌려준다.
export function installBlock(text: string | undefined, shell: Shell): string | undefined {
  const block = wrapper(shell)
  const current = text ?? ''
  const nl = current.includes('\r\n') ? '\r\n' : '\n'
  const start = current.indexOf(BEGIN)
  if (start >= 0) {
    const end = current.indexOf(END, start)
    if (end >= 0 && current.slice(start, end + END.length).replace(/\r\n/g, '\n') === block) return undefined
  }
  const base = removeBlock(current).replace(/(\r?\n)*$/, '')
  return (base ? base + nl + nl : '') + block.replace(/\n/g, nl) + nl
}
