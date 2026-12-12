package com.mychat.v2.ui

/**
 * 把 Markdown 切成顶层块，分别渲染（2026-12-12，2.1.5）。
 *
 * 为什么要切：
 * - 流式回复每 66ms 更新一次；整篇重新解析排版的开销随长度增长，几千字后明显卡顿。切块后只有还在变的最后一块需要重排。
 * - Markwon 的表格插件在自定义行高下算错行高，单元格文字互相重叠；表格改用 Compose 原生绘制（[MdBlock.Table]）。
 *
 * 规则：空行分块（围栏代码块内的空行不算）；表格（表头行 + 分隔行 + 数据行）单独成块，即使前后没有空行。
 */
sealed class MdBlock {
    data class Text(val text: String) : MdBlock()
    data class Table(val header: List<String>, val align: List<Align>, val rows: List<List<String>>) : MdBlock()

    enum class Align { Start, Center, End }
}

object MarkdownBlocks {
    private val FENCE = Regex("""^ {0,3}(`{3,}|~{3,})""")
    private val SEP_CELL = Regex("""^\s*:?-{1,}:?\s*$""")

    fun split(text: String): List<MdBlock> {
        val out = ArrayList<MdBlock>()
        val buf = ArrayList<String>()
        fun flush() {
            if (buf.isNotEmpty()) out += MdBlock.Text(buf.joinToString("\n"))
            buf.clear()
        }
        val lines = text.replace("\r\n", "\n").split('\n')
        var fence: String? = null
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (fence != null) {
                buf += line
                val t = line.trim()
                if (t.length >= fence.length && t.all { it == fence!![0] }) {
                    fence = null
                    flush() // 代码块结束：后面的内容另起一块
                }
                i++
                continue
            }
            val m = FENCE.find(line)
            if (m != null) {
                // 围栏开始：前面的内容先成块，代码块整体放进一个块
                flush()
                fence = m.groupValues[1]
                buf += line
                i++
                continue
            }
            if (line.isBlank()) {
                flush()
                i++
                continue
            }
            if (isRow(line) && i + 1 < lines.size && isSeparator(lines[i + 1])) {
                val header = cells(line)
                val sep = cells(lines[i + 1])
                if (sep.size == header.size) {
                    flush()
                    val rows = ArrayList<List<String>>()
                    var j = i + 2
                    while (j < lines.size && isRow(lines[j]) && lines[j].isNotBlank()) {
                        val c = cells(lines[j])
                        rows += List(header.size) { k -> c.getOrElse(k) { "" } }
                        j++
                    }
                    out += MdBlock.Table(header, sep.map(::align), rows)
                    i = j
                    continue
                }
            }
            buf += line
            i++
        }
        flush()
        return out
    }

    private fun isRow(line: String) = line.trimStart().startsWith("|") || (line.contains('|') && cells(line).size >= 2)

    private fun isSeparator(line: String): Boolean {
        if (!line.contains('-')) return false
        val c = cells(line)
        return c.isNotEmpty() && c.all { SEP_CELL.matches(it) }
    }

    private fun align(sep: String): MdBlock.Align {
        val s = sep.trim()
        return when {
            s.startsWith(":") && s.endsWith(":") -> MdBlock.Align.Center
            s.endsWith(":") -> MdBlock.Align.End
            else -> MdBlock.Align.Start
        }
    }

    /** 按未转义、不在行内代码里的 | 切单元格；去掉首尾的边框 | */
    fun cells(line: String): List<String> {
        var s = line.trim()
        if (s.startsWith("|")) s = s.substring(1)
        if (s.endsWith("|") && !s.endsWith("\\|")) s = s.dropLast(1)
        val out = ArrayList<String>()
        val cur = StringBuilder()
        var inCode = false
        var k = 0
        while (k < s.length) {
            val ch = s[k]
            when {
                ch == '\\' && k + 1 < s.length && s[k + 1] == '|' -> { cur.append('|'); k++ }
                ch == '`' -> { inCode = !inCode; cur.append(ch) }
                ch == '|' && !inCode -> { out += cur.toString().trim(); cur.clear() }
                else -> cur.append(ch)
            }
            k++
        }
        out += cur.toString().trim()
        return out
    }
}
