package com.mychat.v2.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Article
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

// ---------------- 品牌 ----------------

@Composable
fun BrandMark(size: Dp = 56.dp) {
    Box(
        Modifier.size(size).clip(RoundedCornerShape(size * 0.3f))
            .background(Brush.linearGradient(listOf(T.accent, Color(0xFFE8956F)))),
        contentAlignment = Alignment.Center,
    ) {
        Text("✦", color = Color.White, fontSize = (size.value * 0.48f).sp, fontWeight = FontWeight.Bold)
    }
}

// ---------------- 状态 ----------------

enum class Tone { Ok, Busy, Warn, Error, Idle }

@Composable
fun toneColor(t: Tone) = when (t) {
    Tone.Ok -> T.success
    Tone.Busy -> T.accent
    Tone.Warn -> T.warning
    Tone.Error -> T.danger
    Tone.Idle -> T.faint
}

/** 小圆点；Busy / Warn 时呼吸 */
@Composable
fun StatusDot(tone: Tone, size: Dp = 8.dp) {
    val pulse = tone == Tone.Busy || tone == Tone.Warn
    val a by rememberInfiniteTransition(label = "dot").animateFloat(
        initialValue = 1f, targetValue = if (pulse) 0.35f else 1f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "a",
    )
    Box(Modifier.size(size).alpha(a).clip(CircleShape).background(toneColor(tone)))
}

@Composable
fun Pill(text: String, tone: Tone? = null, modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null) {
    Row(
        modifier.clip(CircleShape).background(T.surfaceAlt).then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 10.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (tone != null) StatusDot(tone, 7.dp)
        Text(text, style = MaterialTheme.typography.labelMedium, color = T.text, maxLines = 1)
        trailing?.invoke()
    }
}

/** 三个跳动的点：Claude 正在思考 */
@Composable
fun TypingDots() {
    val tr = rememberInfiniteTransition(label = "typing")
    Row(Modifier.padding(vertical = 10.dp, horizontal = 2.dp), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        repeat(3) { i ->
            val s by tr.animateFloat(
                initialValue = 0.6f, targetValue = 1f,
                animationSpec = infiniteRepeatable(tween(500, delayMillis = i * 160, easing = LinearEasing), RepeatMode.Reverse), label = "d$i",
            )
            Box(Modifier.size(7.dp).scale(s).alpha(s).clip(CircleShape).background(T.accent))
        }
    }
}

/** 顶部连接横幅：只在没连上时出现 */
@Composable
fun ConnectionBanner(visible: Boolean, text: String, tone: Tone) {
    AnimatedVisibility(visible, enter = expandVertically(), exit = shrinkVertically()) {
        val bg = when (tone) {
            Tone.Error -> T.dangerSoft
            Tone.Warn -> T.warningSoft
            else -> T.surfaceAlt
        }
        Row(
            Modifier.fillMaxWidth().background(bg).padding(horizontal = 16.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (tone == Tone.Busy || tone == Tone.Warn) {
                CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = toneColor(tone))
            } else {
                StatusDot(tone)
            }
            Spacer(Modifier.width(10.dp))
            Text(text, style = MaterialTheme.typography.labelMedium, color = T.text)
        }
    }
}

// ---------------- 按钮与输入 ----------------

@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, icon: ImageVector? = null, danger: Boolean = false) {
    Button(
        onClick, modifier.height(52.dp), enabled = enabled && !loading, shape = RoundedCornerShape(16.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (danger) T.danger else T.accent, contentColor = T.onAccent,
            disabledContainerColor = T.surfaceAlt, disabledContentColor = T.faint,
        ),
        elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
    ) {
        if (loading) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = T.faint)
        } else {
            if (icon != null) { Icon(icon, null, Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)) }
            Text(text, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, icon: ImageVector? = null, danger: Boolean = false) {
    OutlinedButton(
        onClick, modifier.height(52.dp), enabled = enabled, shape = RoundedCornerShape(16.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, if (danger) T.danger.copy(alpha = 0.5f) else T.outline),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = if (danger) T.danger else T.text),
    ) {
        if (icon != null) { Icon(icon, null, Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)) }
        Text(text, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
fun AppTextField(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier,
    singleLine: Boolean = true, password: Boolean = false, mono: Boolean = false, minLines: Int = 1,
) {
    OutlinedTextField(
        value, onChange, modifier.fillMaxWidth(), label = { Text(label) }, singleLine = singleLine, minLines = minLines,
        visualTransformation = if (password) androidx.compose.ui.text.input.PasswordVisualTransformation() else VisualTransformation.None,
        textStyle = MaterialTheme.typography.bodyLarge.copy(fontFamily = if (mono) Mono else null, fontSize = if (mono) 13.sp else 16.sp),
        shape = RoundedCornerShape(14.dp),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = T.accent, unfocusedBorderColor = T.outline, focusedLabelColor = T.accent,
            unfocusedContainerColor = T.surface, focusedContainerColor = T.surface, cursorColor = T.accent,
        ),
    )
}

// ---------------- 容器 ----------------

@Composable
fun SectionCard(modifier: Modifier = Modifier, border: Color? = null, padding: PaddingValues = PaddingValues(16.dp), spacing: Dp = 10.dp, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(T.surface)
            .border(1.dp, border ?: T.outline, RoundedCornerShape(20.dp)).padding(padding),
        verticalArrangement = Arrangement.spacedBy(spacing),
        content = content,
    )
}

@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(text.uppercase(), style = MaterialTheme.typography.labelSmall, modifier = modifier.padding(start = 4.dp, top = 8.dp, bottom = 2.dp))
}

@Composable
fun ListRow(title: String, subtitle: String? = null, leading: (@Composable () -> Unit)? = null, trailing: (@Composable RowScope.() -> Unit)? = null, onClick: (() -> Unit)? = null) {
    Row(
        Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) { leading(); Spacer(Modifier.width(14.dp)) }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall, maxLines = 1)
        }
        trailing?.invoke(this)
    }
}

@Composable
fun IconTile(icon: ImageVector, tint: Color = T.accent, bg: Color = T.accentSoft, size: Dp = 40.dp) {
    Box(Modifier.size(size).clip(RoundedCornerShape(size * 0.3f)).background(bg), contentAlignment = Alignment.Center) {
        Icon(icon, null, tint = tint, modifier = Modifier.size(size * 0.5f))
    }
}

/** 等宽代码块；可选高亮不可见字符（审批、hooks） */
@Composable
fun CodeBlock(text: String, modifier: Modifier = Modifier, highlightInvisible: Boolean = false, maxHeight: Dp = 280.dp, danger: Boolean = false) {
    val segs = if (highlightInvisible) Invisible.segments(text) else listOf(Invisible.Segment(text, false))
    val hl = T.danger
    SelectionContainer {
        Box(
            modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (danger) T.dangerSoft else T.code)
                .border(1.dp, if (danger) T.danger.copy(alpha = 0.25f) else T.outline, RoundedCornerShape(12.dp))
                .heightIn(max = maxHeight).verticalScroll(rememberScrollState()),
        ) {
            Text(
                buildAnnotatedString {
                    segs.forEach { s -> if (s.invisible) withStyle(SpanStyle(color = Color.White, background = hl, fontWeight = FontWeight.Bold)) { append(s.text) } else append(s.text) }
                },
                fontFamily = Mono, fontSize = 12.5.sp, lineHeight = 18.sp, color = T.text,
                modifier = Modifier.horizontalScroll(rememberScrollState()).padding(12.dp),
            )
        }
    }
}

// ---------------- 工具调用 ----------------

fun toolIcon(name: String): ImageVector = when (name) {
    "Bash", "BashOutput", "KillShell" -> Icons.Rounded.Terminal
    "Read", "NotebookRead" -> Icons.Rounded.Article
    "Edit", "Write", "MultiEdit", "NotebookEdit" -> Icons.Rounded.Edit
    "Grep", "Glob", "LS" -> Icons.Rounded.Search
    "WebFetch", "WebSearch" -> Icons.Rounded.Language
    else -> Icons.Rounded.Build
}

/** 工具调用的一行摘要：命令、文件路径、搜索词 */
fun toolSummary(name: String, input: Any?): String {
    val o = input as? JSONObject ?: return input?.toString().orEmpty()
    val v = listOf("command", "file_path", "path", "pattern", "url", "query", "notebook_path", "description")
        .firstNotNullOfOrNull { k -> o.optString(k).takeIf { it.isNotEmpty() } }
    return (v ?: o.toString()).replace('\n', ' ').let { if (name == "Read" || name == "Edit" || name == "Write") it.substringAfterLast('/') else it }
}

fun relativeTime(ts: Long, now: Long = System.currentTimeMillis()): String {
    if (ts <= 0) return ""
    val d = (now - ts) / 1000
    return when {
        d < 60 -> "刚刚"
        d < 3600 -> "${d / 60} 分钟前"
        d < 86400 -> "${d / 3600} 小时前"
        d < 86400 * 7 -> "${d / 86400} 天前"
        else -> java.text.SimpleDateFormat("M月d日", java.util.Locale.CHINA).format(java.util.Date(ts))
    }
}

/** 路径缩写：主目录显示为 ~ */
fun shortPath(p: String?, home: String? = null): String {
    if (p == null) return ""
    if (home != null && p.startsWith(home)) return "~" + p.removePrefix(home)
    val m = Regex("^/Users/[^/]+").find(p) ?: return p
    return "~" + p.removePrefix(m.value)
}

/** claude-opus-5-5 → Opus 5.5；claude-sonnet-4-5-20250929 → Sonnet 4.5 */
fun prettyModel(id: String?): String {
    if (id.isNullOrEmpty()) return "模型"
    val parts = id.removePrefix("claude-").split('-').filter { !(it.length >= 8 && it.all(Char::isDigit)) }
    val name = parts.takeWhile { p -> p.any { !it.isDigit() } }.joinToString(" ") { it.replaceFirstChar(Char::uppercase) }
    val ver = parts.dropWhile { p -> p.any { !it.isDigit() } }.joinToString(".")
    return listOf(name, ver).filter { it.isNotEmpty() }.joinToString(" ")
}
