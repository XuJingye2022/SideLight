import { Extension, markInputRule } from '@tiptap/core'

/**
 * 中文等文字紧贴 Markdown 行内定界符时的补充输入规则。
 *
 * Tiptap 自带的 Bold / Italic / Strike 输入规则开头都是 `(?:^|\s)`，只认行首或空白后的
 * 定界符；`通过**专家社区**` 的 `**` 紧贴「过」就永远不命中。这里给三枚 mark 各补一条规则，
 * 开头用零宽后顾，只在前面是「非空白、非同类定界符、非反斜杠」时接管；行首与空白后仍交回
 * 默认规则，不重复处理。
 *
 * 为什么不能把 `(?:^|\s)` 改成把前一个字符捕获进来的前缀：`markInputRule` 的 `match[0]`
 * 就是被替换的整段，`range.from` 从它开头算起，handler 会删掉内容之前的所有字符
 * （`tr.delete(range.from + startSpaces, textStart)`）。前缀一旦被吃进 `match[0]`，紧贴的
 * 「过」也会被删。零宽后顾只检查前一个字符、不计入 `match[0]`，`index` 仍落在定界符上。
 *
 * 不扩 `_` / `__`：CommonMark 不把中文等 Unicode 字母词内的下划线当强调，扩容会让手打
 * 立刻变样式、保存重开却仍是字面，编辑结果与解析结果不一致。星号与删除线没有这条词内限制。
 *
 * 代码块 / 行内代码由 Tiptap 输入规则插件在调用 find 前统一排除，这里不另加状态或判断。
 */

export type AdjacentInlineMarkKind = 'bold' | 'italic' | 'strike'

export type AdjacentInlineMarkMatch = {
  /** 命中串在「光标前文本」里的起点，正落在开定界符上（后顾是零宽，不算进命中串） */
  index: number
  /** 从开定界符到收定界符的整段，等于 text.slice(index) */
  text: string
  /** 定界符里的内容；markInputRule 会删掉两端定界符并加 mark */
  replaceWith: string
}

const PATTERNS: Record<AdjacentInlineMarkKind, RegExp> = {
  // 与 @tiptap/extension-bold 的 starInputRegex 同形，只把 `(?:^|\s)` 换成零宽后顾
  bold: /(?<=[^\s*\\])\*\*(?!\s+\*\*)((?:[^*]+))\*\*(?!\s+\*\*)$/,
  // 同上：@tiptap/extension-italic 的 starInputRegex
  italic: /(?<=[^\s*\\])\*(?!\s+\*)((?:[^*]+))\*(?!\s+\*)$/,
  // 同上：@tiptap/extension-strike 的 inputRegex
  strike: /(?<=[^\s~\\])~~(?!\s+~~)((?:[^~]+))~~(?!\s+~~)$/,
}

const KINDS: readonly AdjacentInlineMarkKind[] = ['bold', 'italic', 'strike']

/**
 * 纯函数判定：入参是「光标前的文本」，只认正好结束在光标处、且开定界符紧贴非空白字符的一段。
 * 命中回 `{index, text, replaceWith}`（与 inlineSyntax 的 typedMatch 同形）；`index` 从定界符
 * 开始，零宽后顾不吃前面的字。未命中回 null。
 */
export function adjacentMarkMatch(
  kind: AdjacentInlineMarkKind,
  text: string,
): AdjacentInlineMarkMatch | null {
  const pattern = PATTERNS[kind]
  if (!pattern) return null
  const match = pattern.exec(text)
  if (!match) return null
  return { index: match.index, text: match[0], replaceWith: match[1] }
}

/**
 * 只往 schema 里已有的 bold / italic / strike 上补规则，不新建 mark；缺哪种就跳过哪种。
 */
export const AdjacentInlineMarks = Extension.create({
  name: 'adjacentInlineMarks',
  addInputRules() {
    const marks = this.editor.schema.marks
    const rules: ReturnType<typeof markInputRule>[] = []
    for (const kind of KINDS) {
      const type = marks[kind]
      if (!type) continue
      rules.push(
        markInputRule({
          find: (text: string) => adjacentMarkMatch(kind, text),
          type,
        }),
      )
    }
    return rules
  },
})
