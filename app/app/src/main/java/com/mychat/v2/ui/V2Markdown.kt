package com.mychat.v2.ui

import android.content.Context
import android.graphics.Typeface
import android.text.method.LinkMovementMethod
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.text.style.TypefaceSpan
import android.util.TypedValue
import android.widget.TextView
import androidx.compose.runtime.Composable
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
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.ext.tables.TableTheme
import org.commonmark.node.Code

/**
 * 助手回复的 Markdown 渲染。
 * 自己配 Markwon 主题，原因：Markwon 默认给行内代码画整行高的灰底，在 1.6 倍行距下变成一块块高灰框，读起来很乱。
 * 这里行内代码只换等宽字体和颜色，不画底；标题字号收敛到正文的 1.0–1.3 倍；不解析 HTML、不自动识别网址。
 */
@Composable
fun Markdown(text: String, modifier: Modifier = Modifier, fontSize: TextUnit = 16.sp, lineHeight: TextUnit = 26.sp) {
    val ctx = LocalContext.current
    val t = T
    val density = LocalDensity.current
    val markwon = remember(t) { buildMarkwon(ctx, t, with(density) { 12.sp.toPx() }) }
    val lineHeightPx = with(density) { lineHeight.toPx() }.toInt()
    AndroidView(
        factory = { c ->
            TextView(c).apply {
                setTextIsSelectable(true)
                movementMethod = LinkMovementMethod.getInstance()
                includeFontPadding = false
            }
        },
        update = { tv ->
            // 内容和样式都没变就不重新解析排版（列表重组时其他消息也会走到这里）
            val key = text.hashCode() * 31 + t.hashCode() + lineHeightPx
            if (tv.tag == key) return@AndroidView
            tv.tag = key
            tv.setTextColor(t.text.toArgb())
            tv.setLinkTextColor(t.accent.toArgb())
            tv.highlightColor = t.accent.copy(alpha = 0.25f).toArgb()
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, fontSize.value)
            tv.lineHeight = lineHeightPx
            markwon.setMarkdown(tv, text)
        },
        modifier = modifier,
    )
}

private fun buildMarkwon(ctx: Context, t: Tokens, codeBlockPadPx: Float): Markwon =
    Markwon.builder(ctx)
        .usePlugin(StrikethroughPlugin.create())
        .usePlugin(TablePlugin.create(TableTheme.Builder().tableBorderColor(t.outline.toArgb()).tableBorderWidth(1).tableCellPadding(codeBlockPadPx.toInt()).tableHeaderRowBackgroundColor(t.surfaceAlt.toArgb()).build()))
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
