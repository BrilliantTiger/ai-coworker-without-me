/// <reference lib="dom" />
// 분석 화면의 SQL 편집기(CodeMirror 6, MIT). PostgreSQL 문법 색, 표 · 칸 이름 채우기, ⌘/Ctrl+Enter 로 돌리기.
import { basicSetup, EditorView } from 'codemirror'
import { Compartment, EditorState, Prec } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { PostgreSQL, sql } from '@codemirror/lang-sql'

type Options = { doc?: string; schema?: Record<string, string[]>; onRun?: () => void; onChange?: () => void; label?: string }

function create(parent: HTMLElement, o: Options = {}) {
  const lang = new Compartment()
  const dialect = (schema?: Record<string, string[]>) => sql({ dialect: PostgreSQL, schema: schema ?? {}, upperCaseKeywords: false })
  // 편집기는 자기 모양을 스크립트로 넣는다. 페이지의 CSP(style-src 'self')를 넓히지 않으려고 그림자 뿌리 안에 둔다:
  // 거기서는 <style> 을 만들지 않고 스타일시트 객체를 붙인다(CSP 가 막는 것은 글로 넣는 스타일이다).
  const root = parent.attachShadow({ mode: 'open' })
  const look = EditorView.theme({
    '&': { fontSize: '13.5px', minHeight: '150px', maxHeight: '46vh', color: '#1c1f3a', backgroundColor: '#fff' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.6' },
    '.cm-content': { padding: '10px 0', minHeight: '130px' },
    '.cm-gutters': { backgroundColor: '#f5f6fa', borderRight: '1px solid #dcdeea', color: '#5d6183' },
    '.cm-activeLine': { backgroundColor: 'rgba(36, 41, 92, 0.04)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(36, 41, 92, 0.08)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgba(242, 132, 92, 0.28)' },
    '.cm-tooltip': { border: '1px solid #dcdeea', borderRadius: '8px', backgroundColor: '#fff', overflow: 'hidden' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: '#24295c', color: '#fff' },
  })
  const view = new EditorView({
    parent: root,
    root,
    state: EditorState.create({
      doc: o.doc ?? '',
      extensions: [
        Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => (o.onRun?.(), true) }])),
        basicSetup,
        look,
        lang.of(dialect(o.schema)),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': o.label ?? 'SQL', spellcheck: 'false' }),
        EditorView.updateListener.of(u => void (u.docChanged && o.onChange?.())),
      ],
    }),
  })
  return {
    get: () => view.state.doc.toString(),
    set: (text: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }),
    insert: (text: string) => (view.dispatch(view.state.replaceSelection(text)), view.focus()),
    // 오류의 자리(1부터 세는 글자 자리)로 간다.
    goto: (position: number) => {
      const at = Math.min(Math.max(position - 1, 0), view.state.doc.length)
      view.dispatch({ selection: { anchor: at }, scrollIntoView: true })
      view.focus()
    },
    schema: (schema: Record<string, string[]>) => view.dispatch({ effects: lang.reconfigure(dialect(schema)) }),
    focus: () => view.focus(),
  }
}
;(globalThis as unknown as { CoworkerEditor: { create: typeof create } }).CoworkerEditor = { create }