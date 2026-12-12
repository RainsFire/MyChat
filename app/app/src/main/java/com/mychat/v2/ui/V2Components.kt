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
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.automirrored.rounded.ArrowBackIos
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material.icons.rounded.Warning
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import org.json.JSONObject

// ---------------- 品牌 ----------------

@Composable
fun BrandMark(size: Dp = 52.dp) {
    Box(
        Modifier.size(size).clip(RoundedCornerShape(size * 0.3f))
            .background(Brush.linearGradient(listOf(T.accent, Color(0xFF5E5CE6)))),
        contentAlignment = Alignment.Center,
    ) {
        Text("✦", color = Color.White, fontSize = (size.value * 0.46f).sp, fontWeight = FontWeight.Bold)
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
fun StatusDot(tone: Tone, size: Dp = 7.dp) {
    val pulse = tone == Tone.Busy || tone == Tone.Warn
    val a by rememberInfiniteTransition(label = "dot").animateFloat(
        initialValue = 1f, targetValue = if (pulse) 0.35f else 1f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "a",
    )
    Box(Modifier.size(size).alpha(a).clip(CircleShape).background(toneColor(tone)))
}

/** 胶囊标签：状态、费用、模式 / 模型选择 */
@Composable
fun Pill(text: String, tone: Tone? = null, modifier: Modifier = Modifier, onClick: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null, warn: Boolean = false) {
    Row(
        modifier.height(28.dp).clip(CircleShape).background(if (warn) T.warningSoft else T.surfaceAlt)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(start = if (tone != null) 9.dp else 11.dp, end = if (trailing != null) 7.dp else 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (tone != null) StatusDot(tone, 6.dp)
        // 空间不够时文字省略、箭头保留（外层给了 weight 时生效）
        Text(text, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelMedium, color = if (warn) T.warning else T.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        trailing?.invoke()
    }
}

/** 三个跳动的点：Claude 正在思考（灰色小气泡） */
@Composable
fun TypingDots() {
    val tr = rememberInfiniteTransition(label = "typing")
    Row(
        Modifier.padding(vertical = 8.dp).clip(RoundedCornerShape(18.dp)).background(T.surfaceAlt).padding(horizontal = 14.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        repeat(3) { i ->
            val s by tr.animateFloat(
                initialValue = 0.4f, targetValue = 1f,
                animationSpec = infiniteRepeatable(tween(480, delayMillis = i * 160, easing = LinearEasing), RepeatMode.Reverse), label = "d$i",
            )
            Box(Modifier.size(7.dp).alpha(s).clip(CircleShape).background(T.muted))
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
            Modifier.fillMaxWidth().background(bg).padding(horizontal = Gap.page, vertical = 9.dp),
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

/** 统一顶栏（iOS 导航栏）：左侧蓝色返回，标题 / 副标题居中，右侧操作，高 52 */
@Composable
fun TopBar(title: String, onBack: (() -> Unit)? = null, subtitle: (@Composable () -> Unit)? = null, actions: @Composable RowScope.() -> Unit = {}) {
    Box(Modifier.fillMaxWidth().statusBarsPadding().height(52.dp)) {
        if (onBack != null) {
            Row(
                Modifier.align(Alignment.CenterStart).padding(start = 4.dp).clip(RoundedCornerShape(10.dp)).clickable(onClick = onBack).padding(horizontal = 6.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) { Icon(Icons.AutoMirrored.Rounded.ArrowBackIos, "返回", tint = T.accent, modifier = Modifier.size(22.dp)) }
        }
        Column(
            Modifier.align(if (onBack != null) Alignment.Center else Alignment.CenterStart).padding(horizontal = if (onBack != null) 64.dp else Gap.page),
            horizontalAlignment = if (onBack != null) Alignment.CenterHorizontally else Alignment.Start,
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            subtitle?.invoke()
        }
        Row(Modifier.align(Alignment.CenterEnd).padding(end = 4.dp), verticalAlignment = Alignment.CenterVertically, content = actions)
    }
}

/** 发丝分隔线（0.5dp） */
@Composable
fun Hairline(modifier: Modifier = Modifier) = HorizontalDivider(modifier, thickness = 0.5.dp, color = T.outline)

/** 提示条：错误 / 警告 */
@Composable
fun Notice(text: String, modifier: Modifier = Modifier, tone: Tone = Tone.Error) {
    val (fg, bg) = when (tone) {
        Tone.Warn -> T.warning to T.warningSoft
        else -> T.danger to T.dangerSoft
    }
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(bg).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(if (tone == Tone.Warn) Icons.Rounded.Warning else Icons.Rounded.ErrorOutline, null, tint = fg, modifier = Modifier.padding(top = 2.dp).size(16.dp))
        Spacer(Modifier.width(8.dp))
        Text(text, style = MaterialTheme.typography.bodySmall.copy(color = fg))
    }
}

// ---------------- 按钮与输入 ----------------

/** 主按钮：高 50；compact 用于卡片内，高 42 */
@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, icon: ImageVector? = null, danger: Boolean = false, compact: Boolean = false) {
    Button(
        onClick, modifier.height(if (compact) 44.dp else 50.dp), enabled = enabled && !loading, shape = RoundedCornerShape(if (compact) 12.dp else 14.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (danger) T.danger else T.accent, contentColor = T.onAccent,
            // iOS 的禁用态：同色变淡，而不是变灰（放在灰卡片里也看得出是按钮）
            disabledContainerColor = (if (danger) T.danger else T.accent).copy(alpha = 0.35f), disabledContentColor = T.onAccent.copy(alpha = 0.9f),
        ),
        elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
        contentPadding = PaddingValues(horizontal = 16.dp),
    ) {
        if (loading) {
            CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = T.faint)
        } else {
            if (icon != null) { Icon(icon, null, Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)) }
            Text(text, style = (if (compact) MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold) else MaterialTheme.typography.labelLarge).copy(color = LocalContentColor.current), maxLines = 1)
        }
    }
}

/** 次要按钮（iOS tinted 按钮）：强调色淡底 + 强调色文字，白底和灰卡片上都清楚 */
@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, icon: ImageVector? = null, danger: Boolean = false, compact: Boolean = false) {
    Button(
        onClick, modifier.height(if (compact) 44.dp else 50.dp), enabled = enabled, shape = RoundedCornerShape(if (compact) 12.dp else 14.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = (if (danger) T.danger else T.accent).copy(alpha = 0.12f), contentColor = if (danger) T.danger else T.accent,
            disabledContainerColor = T.surfaceAlt, disabledContentColor = T.faint,
        ),
        elevation = ButtonDefaults.buttonElevation(0.dp, 0.dp, 0.dp),
        contentPadding = PaddingValues(horizontal = 16.dp),
    ) {
        if (icon != null) { Icon(icon, null, Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)) }
        Text(text, style = (if (compact) MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold) else MaterialTheme.typography.labelLarge).copy(color = LocalContentColor.current), maxLines = 1)
    }
}

/**
 * 输入框：标签在框外上方（不用浮动标签，中文更清爽），聚焦时描边变强调色；密码可切换显示。
 * label 为 null 时只显示占位文字。
 */
@Composable
fun AppTextField(
    value: String, onChange: (String) -> Unit, label: String?, modifier: Modifier = Modifier,
    placeholder: String? = null, singleLine: Boolean = true, password: Boolean = false, mono: Boolean = false, minLines: Int = 1,
    keyboardType: KeyboardType = KeyboardType.Text, imeAction: ImeAction = ImeAction.Default, onIme: (() -> Unit)? = null,
    fieldModifier: Modifier = Modifier, // 作用在输入框本身（例如 focusRequester）
) {
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    var reveal by remember { mutableStateOf(false) }
    Column(modifier.fillMaxWidth()) {
        if (label != null) {
            Text(label, style = MaterialTheme.typography.labelMedium.copy(color = if (focused) T.accent else T.muted), modifier = Modifier.padding(start = 2.dp, bottom = 6.dp))
        }
        val style = MaterialTheme.typography.bodyLarge.copy(color = T.text, fontFamily = if (mono) Mono else null, fontSize = if (mono) 13.sp else 15.5.sp, lineHeight = if (mono) 19.sp else 22.sp)
        BasicTextField(
            value, onChange, Modifier.fillMaxWidth().then(fieldModifier), textStyle = style, singleLine = singleLine, minLines = minLines, maxLines = if (singleLine) 1 else 8,
            visualTransformation = if (password && !reveal) PasswordVisualTransformation() else VisualTransformation.None,
            keyboardOptions = KeyboardOptions(keyboardType = if (password) KeyboardType.Password else keyboardType, imeAction = imeAction),
            keyboardActions = if (onIme != null) KeyboardActions(onAny = { onIme() }) else KeyboardActions.Default, // 不覆盖时「下一项」会自动跳到下个输入框
            cursorBrush = SolidColor(T.accent), interactionSource = src,
            decorationBox = { inner ->
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 50.dp).clip(RoundedCornerShape(12.dp)).background(T.surface)
                        .border(1.dp, if (focused) T.accent else T.outline, RoundedCornerShape(12.dp))
                        .padding(start = 14.dp, end = if (password) 4.dp else 14.dp, top = 12.dp, bottom = 12.dp),
                    verticalAlignment = if (singleLine) Alignment.CenterVertically else Alignment.Top,
                ) {
                    Box(Modifier.weight(1f)) {
                        if (value.isEmpty() && placeholder != null) Text(placeholder, style = style.copy(color = T.faint))
                        inner()
                    }
                    if (password) {
                        Icon(
                            if (reveal) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (reveal) "隐藏密码" else "显示密码", tint = T.faint,
                            modifier = Modifier.clip(CircleShape).clickable { reveal = !reveal }.padding(8.dp).size(18.dp),
                        )
                    }
                }
            },
        )
    }
}

// ---------------- 容器 ----------------

@Composable
fun SectionCard(modifier: Modifier = Modifier, border: Color? = null, padding: PaddingValues = PaddingValues(16.dp), spacing: Dp = 12.dp, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(T.surfaceAlt)
            .then(if (border != null) Modifier.border(1.dp, border, RoundedCornerShape(16.dp)) else Modifier).padding(padding),
        verticalArrangement = Arrangement.spacedBy(spacing),
        content = content,
    )
}

/** 分组标题：卡片上方的小字 */
@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.labelMedium, modifier = modifier.padding(start = 6.dp, top = Gap.l, bottom = Gap.s))
}

/** 卡片内分隔线，从文字起点开始 */
@Composable
fun InsetDivider(start: Dp = 66.dp) = HorizontalDivider(color = T.outline, thickness = 0.5.dp, modifier = Modifier.padding(start = start))

@Composable
fun ListRow(
    title: String, subtitle: String? = null, leading: (@Composable () -> Unit)? = null, trailing: (@Composable RowScope.() -> Unit)? = null,
    onClick: (() -> Unit)? = null, monoSubtitle: Boolean = false, titleColor: Color? = null,
) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) { leading(); Spacer(Modifier.width(14.dp)) }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium.copy(color = titleColor ?: T.text), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(
                subtitle, style = if (monoSubtitle) MaterialTheme.typography.bodySmall.copy(fontFamily = Mono, fontSize = 12.sp) else MaterialTheme.typography.bodySmall,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
        }
        if (trailing != null) { Spacer(Modifier.width(Gap.s)); trailing(this) }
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
            modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(if (danger) T.dangerSoft else T.bg)
                .heightIn(max = maxHeight).verticalScroll(rememberScrollState()),
        ) {
            Text(
                buildAnnotatedString {
                    segs.forEach { s -> if (s.invisible) withStyle(SpanStyle(color = Color.White, background = hl, fontWeight = FontWeight.Bold)) { append(s.text) } else append(s.text) }
                },
                fontFamily = Mono, fontSize = 12.5.sp, lineHeight = 19.sp, color = T.text,
                modifier = Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 10.dp),
            )
        }
    }
}

/** 单行命令：等宽、横向滚动、点右侧复制 */
@Composable
fun CommandLine(text: String, modifier: Modifier = Modifier) {
    val clip = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { kotlinx.coroutines.delay(1500); copied = false } }
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(T.code).padding(start = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text, fontFamily = Mono, fontSize = 12.5.sp, color = T.text, maxLines = 1, softWrap = false,
            modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(vertical = 9.dp),
        )
        Icon(
            if (copied) Icons.Rounded.Check else Icons.Rounded.ContentCopy, "复制", tint = if (copied) T.success else T.faint,
            modifier = Modifier.clickable { clip.setText(AnnotatedString(text)); copied = true }.padding(10.dp).size(16.dp),
        )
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
    if (!id.startsWith("claude-")) return id // 第三方模型（如 glm-5.3）原样显示
    val parts = id.removePrefix("claude-").split('-').filter { !(it.length >= 8 && it.all(Char::isDigit)) }
    val name = parts.takeWhile { p -> p.any { !it.isDigit() } }.joinToString(" ") { it.replaceFirstChar(Char::uppercase) }
    val ver = parts.dropWhile { p -> p.any { !it.isDigit() } }.joinToString(".")
    return listOf(name, ver).filter { it.isNotEmpty() }.joinToString(" ")
}
