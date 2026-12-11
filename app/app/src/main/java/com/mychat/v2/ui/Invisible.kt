package com.mychat.v2.ui

/**
 * 审批弹窗：把不可见字符和容易混淆的空白显示出来（设计文档 3.11 / 7.3）。
 * 例如零宽字符、双向文本控制符（可以让 `rm -rf ~` 看起来像别的命令）、不换行空格、全角空格。
 */
object Invisible {
    data class Segment(val text: String, val invisible: Boolean)

    fun isSuspicious(cp: Int): Boolean = when {
        cp == '\n'.code || cp == '\t'.code -> false
        cp < 0x20 || cp == 0x7f -> true // 其他控制字符（含 \r、ESC）
        cp in 0x80..0x9f -> true
        cp == 0x00a0 || cp == 0x00ad -> true // 不换行空格、软连字符
        cp in 0x200b..0x200f -> true // 零宽、LRM/RLM
        cp in 0x202a..0x202e -> true // 双向嵌入 / 覆盖
        cp in 0x2060..0x2069 -> true // 词连接符、双向隔离
        cp == 0x2028 || cp == 0x2029 -> true
        cp in 0x2000..0x200a || cp == 0x202f || cp == 0x205f || cp == 0x3000 -> true // 各种宽度的空格
        cp == 0xfeff -> true
        cp in 0xfff9..0xfffb -> true
        cp in 0xe0000..0xe007f -> true // 标签字符（可藏隐形文本）
        Character.getType(cp) == Character.PRIVATE_USE.toInt() -> true
        else -> false
    }

    /** 把文本切成普通段和可疑字符段；可疑字符显示为 ⟦U+XXXX⟧ */
    fun segments(s: String): List<Segment> {
        val out = mutableListOf<Segment>()
        val buf = StringBuilder()
        var i = 0
        while (i < s.length) {
            val cp = s.codePointAt(i)
            if (isSuspicious(cp)) {
                if (buf.isNotEmpty()) { out.add(Segment(buf.toString(), false)); buf.clear() }
                out.add(Segment("⟦U+%04X⟧".format(cp), true))
            } else {
                buf.appendCodePoint(cp)
            }
            i += Character.charCount(cp)
        }
        if (buf.isNotEmpty()) out.add(Segment(buf.toString(), false))
        return out
    }

    fun count(s: String): Int = segments(s).count { it.invisible }
}
