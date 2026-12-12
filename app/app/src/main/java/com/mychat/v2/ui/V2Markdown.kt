package com.mychat.v2.ui

import android.content.Context
import android.graphics.Typeface
import android.text.method.LinkMovementMethod
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.widget.TextView
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.MarkwonSpansFactory
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import org.commonmark.node.Code

/**
 * 助手回复的 Markdown 渲染。
 * 自己配 Markwon 主题，原因：Markwon 默认给行内代码画整行高的灰底，在 1.6 倍行距下变成一块块高灰框，读起来很乱。
 * 这里行内代码只换等宽字体和颜色，不画底；标题字号收敛到正文的 1.0–1.3 倍；不解析 HTML、不自动识别网址。
 *
 * （2026-12-12，2.1.5）按顶层块分开渲染（见 [MarkdownBlocks]）：流式时只有最后一块在变，其他块不重排；
 * 表格用 Compose 原生绘制（[MdTable]），~~Markwon TablePlugin~~ 在自定义行高下单元格重叠。
 */
@Composable
fun Markdown(text: String, modifier: Modifier = Modifier, baseFontSize: TextUnit = 16.sp, baseLineHeight: TextUnit = 26.sp) {
    // 设置里的「字体大小」（2.1.9）
    val sc = LocalTextScale.current
    val fontSize = baseFontSize * sc
    val lineHeight = baseLineHeight * sc
    val blocks = remember(text) { MarkdownBlocks.split(text) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        blocks.forEachIndexed { i, b ->
            key(i) {
                when (b) {
                    is MdBlock.Text -> MarkdownText(b.text, Modifier.fillMaxWidth(), fontSize, lineHeight)
                    is MdBlock.Table -> MdTable(b, fontSize * 0.875f)
                }
            }
        }
    }
}

@Composable
private fun MarkdownText(text: String, modifier: Modifier, fontSize: TextUnit, lineHeight: TextUnit) {
    val ctx = LocalContext.current
    val t = T
    val density = LocalDensity.current
    val sc = LocalTextScale.current
    // 代码块字号和边距也跟着缩放；倍数变了要重新建 Markwon（key 里带上）
    val markwon = remember(t, sc) { buildMarkwon(ctx, t, with(density) { 12.sp.toPx() } * sc) }
    val lineHeightPx = with(density) { lineHeight.toPx() }.toInt()
    // 解析放到后台线程，主线程只排版（2.1.5）。首次显示同步解析：否则先空后满，打开会话时滚动位置会跳
    var parsed by remember(markwon) { mutableStateOf(text to markwon.toMarkdown(text)) }
    LaunchedEffect(text, markwon) {
        if (parsed.first != text) {
            val sp = withContext(Dispatchers.Default) { markwon.toMarkdown(text) }
            parsed = text to sp
        }
    }
    val (src, spanned) = parsed
    AndroidView(
        factory = { c ->
            TextView(c).apply {
                setTextIsSelectable(true)
                movementMethod = LinkMovementMethod.getInstance()
                includeFontPadding = false
            }
        },
        update = { tv ->
            // 内容和样式都没变就不重新解析排版（列表重组时其他消息、其他块也会走到这里）
            val key = src.hashCode() * 31 + t.hashCode() + lineHeightPx + fontSize.value.hashCode() * 7
            if (tv.tag == key) return@AndroidView
            tv.tag = key
            tv.setTextColor(t.text.toArgb())
            tv.setLinkTextColor(t.accent.toArgb())
            tv.highlightColor = t.accent.copy(alpha = 0.25f).toArgb()
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSize.value)
            tv.lineHeight = lineHeightPx
            markwon.setParsedMarkdown(tv, spanned)
        },
        modifier = modifier,
    )
}

/** 表格：列宽取内容宽度（上限 220dp，超出换行），同一行等高；整表比屏幕宽时可左右滑动 */
@Composable
private fun MdTable(table: MdBlock.Table, fontSize: TextUnit) {
    val t = T
    val cap = 220.dp
    val pad = 8.dp
    val rows = listOf(table.header) + table.rows
    val line = t.outline
    Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
        Layout(
            content = {
                rows.forEachIndexed { r, cells ->
                    cells.forEachIndexed { c, cell ->
                        Text(
                            inlineMarkdown(cell, t),
                            Modifier
                                .background(if (r == 0) t.surfaceAlt else t.bg)
                                .padding(horizontal = pad, vertical = 6.dp),
                            color = t.text,
                            fontSize = fontSize,
                            lineHeight = fontSize * 1.45f,
                            fontWeight = if (r == 0) FontWeight.SemiBold else null,
                            textAlign = when (table.align.getOrNull(c)) {
                                MdBlock.Align.Center -> TextAlign.Center
                                MdBlock.Align.End -> TextAlign.End
                                else -> TextAlign.Start
                            },
                        )
                    }
                }
            },
            // 格子之间留 1dp 缝，透出线条色，就是表格线
            modifier = Modifier.background(line),
        ) { ms, _ ->
            val nCol = table.header.size
            val capPx = cap.roundToPx()
            val minPx = 40.dp.roundToPx()
            val colW = IntArray(nCol) { c ->
                var w = minPx
                for (r in rows.indices) w = maxOf(w, minOf(ms[r * nCol + c].maxIntrinsicWidth(Int.MAX_VALUE), capPx))
                w
            }
            val rowH = IntArray(rows.size) { r ->
                var h = 0
                for (c in 0 until nCol) h = maxOf(h, ms[r * nCol + c].minIntrinsicHeight(colW[c]))
                h
            }
            val ps = ms.mapIndexed { k, m -> m.measure(Constraints.fixed(colW[k % nCol], rowH[k / nCol])) }
            val gap = 1.dp.roundToPx()
            val width = colW.sum() + gap * (nCol + 1)
            val height = rowH.sum() + gap * (rows.size + 1)
            layout(width, height) {
                var y = gap
                for (r in rows.indices) {
                    var x = gap
                    for (c in 0 until nCol) {
                        ps[r * nCol + c].place(x, y)
                        x += colW[c] + gap
                    }
                    y += rowH[r] + gap
                }
            }
        }
    }
}

/** 单元格里的行内 Markdown：**粗体**、*斜体*、`代码`、~~删除线~~ */
internal fun inlineMarkdown(s: String, t: Tokens): AnnotatedString = buildAnnotatedString {
    var i = 0
    fun closing(tok: String, from: Int) = s.indexOf(tok, from).takeIf { it > from }
    while (i < s.length) {
        when {
            s.startsWith("`", i) -> {
                val e = closing("`", i + 1)
                if (e != null) {
                    withStyle(SpanStyle(fontFamily = Mono, color = t.inlineCode)) { append(s.substring(i + 1, e)) }
                    i = e + 1; continue
                }
            }
            s.startsWith("**", i) -> {
                val e = closing("**", i + 2)
                if (e != null) {
                    withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(s.substring(i + 2, e)) }
                    i = e + 2; continue
                }
            }
            s.startsWith("~~", i) -> {
                val e = closing("~~", i + 2)
                if (e != null) {
                    withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { append(s.substring(i + 2, e)) }
                    i = e + 2; continue
                }
            }
            s[i] == '*' || s[i] == '_' -> {
                val e = closing(s[i].toString(), i + 1)
                if (e != null) {
                    withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(s.substring(i + 1, e)) }
                    i = e + 1; continue
                }
            }
        }
        append(s[i]); i++
    }
}

private fun buildMarkwon(ctx: Context, t: Tokens, codeBlockPadPx: Float): Markwon =
    Markwon.builder(ctx)
        .usePlugin(StrikethroughPlugin.create())
        .usePlugin(object : AbstractMarkwonPlugin() {
            override fun configureTheme(b: MarkwonTheme.Builder) {
                b.linkColor(t.accent.toArgb())
                    .isLinkUnderlined(false)
                    .codeBlockTextColor(t.text.toArgb())
                    .codeBlockBackgroundColor(t.surfaceAlt.toArgb())
                    .codeBlockTypeface(Typeface.MONOSPACE)
                    .codeBlockTextSize((codeBlockPadPx * 1.05f).toInt())
                    .codeBlockMargin(codeBlockPadPx.toInt())
                    .headingBreakHeight(0)
                    .headingTextSizeMultipliers(floatArrayOf(1.3f, 1.2f, 1.1f, 1.0f, 1.0f, 1.0f))
                    .blockQuoteColor(t.outline.toArgb())
                    .listItemColor(t.muted.toArgb())
                    .bulletWidth((codeBlockPadPx * 0.45f).toInt())
                    .thematicBreakColor(t.outline.toArgb())
            }

            override fun configureSpansFactory(b: MarkwonSpansFactory.Builder) {
                // 行内代码：等宽 + 靛蓝色，略小一号，不画背景
                b.setFactory(Code::class.java) { _, _ ->
                    arrayOf(TypefaceSpan("monospace"), ForegroundColorSpan(t.inlineCode.toArgb()), RelativeSizeSpan(0.92f))
                }
            }
        })
        .build()
