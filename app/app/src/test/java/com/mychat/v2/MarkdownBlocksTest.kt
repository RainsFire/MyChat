package com.mychat.v2

import com.mychat.v2.ui.MarkdownBlocks
import com.mychat.v2.ui.MdBlock
import org.junit.Assert.assertEquals
import org.junit.Test

class MarkdownBlocksTest {
    private fun texts(md: String) = MarkdownBlocks.split(md).map { (it as? MdBlock.Text)?.text ?: "<table>" }

    @Test
    fun blankLinesSplitBlocks() {
        assertEquals(listOf("# 标题", "第一段\n续行", "- a\n- b"), texts("# 标题\n\n第一段\n续行\n\n\n- a\n- b\n"))
    }

    @Test
    fun fencedCodeKeepsBlankLinesInOneBlock() {
        val md = "前文\n```python\ndef f():\n\n    return 1\n```\n后文"
        assertEquals(listOf("前文", "```python\ndef f():\n\n    return 1\n```", "后文"), texts(md))
    }

    @Test
    fun unclosedFenceWhileStreaming() {
        // 流式中代码块还没结束：后面的内容都算代码块，不被空行切开
        assertEquals(listOf("```go\nfunc main() {\n\n  x"), texts("```go\nfunc main() {\n\n  x"))
    }

    @Test
    fun longerClosingFenceAndTilde() {
        assertEquals(listOf("~~~\n```\n~~~", "b"), texts("~~~\n```\n~~~\n\nb"))
        assertEquals(listOf("````\n```\ninner\n```\n````"), texts("````\n```\ninner\n```\n````"))
    }

    @Test
    fun tableBecomesOwnBlockEvenWithoutBlankLines() {
        val md = "说明：\n| 类型 | 名称 | 作用 |\n|:---|:---:|---:|\n| 0x00 | DATA | 承载 `body` |\n| 0x01 | HEADERS |\n### 下一节"
        val b = MarkdownBlocks.split(md)
        assertEquals(3, b.size)
        assertEquals(MdBlock.Text("说明："), b[0])
        val t = b[1] as MdBlock.Table
        assertEquals(listOf("类型", "名称", "作用"), t.header)
        assertEquals(listOf(MdBlock.Align.Start, MdBlock.Align.Center, MdBlock.Align.End), t.align)
        assertEquals(listOf(listOf("0x00", "DATA", "承载 `body`"), listOf("0x01", "HEADERS", "")), t.rows)
        assertEquals(MdBlock.Text("### 下一节"), b[2])
    }

    @Test
    fun pipesInsideCodeOrEscapedDoNotSplitCells() {
        assertEquals(listOf("a", "`x | y`", "c|d"), MarkdownBlocks.cells("| a | `x | y` | c\\|d |"))
    }

    @Test
    fun tableHeaderWithoutSeparatorYetStaysText() {
        // 流式中只到了表头：先按文字显示，分隔行到了再变成表格
        assertEquals(listOf("| a | b |"), texts("| a | b |"))
        assertEquals(listOf("<table>"), texts("| a | b |\n|---|---|"))
    }

    @Test
    fun tableInsideCodeFenceIsNotTable() {
        assertEquals(listOf("```\n| a | b |\n|---|---|\n```"), texts("```\n| a | b |\n|---|---|\n```"))
    }
}
