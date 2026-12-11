package com.mychat.v2.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * v2 设计系统：暖白纸张底色 + 陶土色强调色，明暗两套。
 * 语义色（成功 / 警告 / 危险 / 代码块等）放在 [Tokens] 里，组件只用语义名字，不直接写色值。
 */
@Immutable
data class Tokens(
    val bg: Color,
    val surface: Color,
    val surfaceAlt: Color,
    val outline: Color,
    val text: Color,
    val muted: Color,
    val faint: Color,
    val accent: Color,
    val onAccent: Color,
    val accentSoft: Color,
    val userBubble: Color,
    val code: Color,
    val success: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
)

private val Light = Tokens(
    bg = Color(0xFFF7F6F2),
    surface = Color(0xFFFFFFFF),
    surfaceAlt = Color(0xFFF0EEE7),
    outline = Color(0xFFE4E1D8),
    text = Color(0xFF1F1E1B),
    muted = Color(0xFF6F6B63),
    faint = Color(0xFFA19C92),
    accent = Color(0xFFC96442),
    onAccent = Color.White,
    accentSoft = Color(0xFFF6E7DF),
    userBubble = Color(0xFFEDE9E0),
    code = Color(0xFFF3F1EB),
    success = Color(0xFF3D8C5C),
    warning = Color(0xFFB7791F),
    warningSoft = Color(0xFFFBF0DC),
    danger = Color(0xFFC0392B),
    dangerSoft = Color(0xFFFBE5E2),
)

private val Dark = Tokens(
    bg = Color(0xFF1A1917),
    surface = Color(0xFF242320),
    surfaceAlt = Color(0xFF2D2B28),
    outline = Color(0xFF3A3733),
    text = Color(0xFFEDEBE5),
    muted = Color(0xFF9E998F),
    faint = Color(0xFF6E6A62),
    accent = Color(0xFFE07B57),
    onAccent = Color(0xFF1A1917),
    accentSoft = Color(0xFF3A2A22),
    userBubble = Color(0xFF302D29),
    code = Color(0xFF201F1C),
    success = Color(0xFF6CC08B),
    warning = Color(0xFFE0A84A),
    warningSoft = Color(0xFF3A3020),
    danger = Color(0xFFE57367),
    dangerSoft = Color(0xFF3D2522),
)

val LocalTokens = staticCompositionLocalOf { Light }

/** 组件里用 `T.accent` 这样取色 */
val T: Tokens @Composable get() = LocalTokens.current

val Mono = FontFamily.Monospace

/**
 * 字号阶梯（为中文调过）：中文不用负字距，正文行高约 1.6 倍；字重只用 Regular / Medium / SemiBold 三档。
 *  display 28 · headline 24/20 · title 17/15.5/14 · body 15.5/14/12.5 · label 15/12.5/11.5
 */
private fun typography(t: Tokens) = Typography(
    displaySmall = TextStyle(fontSize = 28.sp, lineHeight = 36.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    headlineMedium = TextStyle(fontSize = 24.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    headlineSmall = TextStyle(fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    titleLarge = TextStyle(fontSize = 17.sp, lineHeight = 24.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    titleMedium = TextStyle(fontSize = 15.5.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium, color = t.text),
    titleSmall = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, color = t.text),
    bodyLarge = TextStyle(fontSize = 15.5.sp, lineHeight = 25.sp, color = t.text),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 22.sp, color = t.text),
    bodySmall = TextStyle(fontSize = 12.5.sp, lineHeight = 19.sp, color = t.muted),
    labelLarge = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp, fontWeight = FontWeight.Medium, color = t.muted),
    labelSmall = TextStyle(fontSize = 11.5.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium, color = t.faint),
)

/** 间距阶梯：所有页面只用这几个值 */
object Gap {
    val xs = 4.dp
    val s = 8.dp
    val m = 12.dp
    val l = 16.dp
    val xl = 20.dp
    val xxl = 24.dp
    val xxxl = 32.dp
    /** 页面左右边距 */
    val page = 20.dp
}

@Composable
fun V2Theme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val t = if (dark) Dark else Light
    val scheme = if (dark) {
        darkColorScheme(
            primary = t.accent, onPrimary = t.onAccent, primaryContainer = t.accentSoft, onPrimaryContainer = t.text,
            secondary = t.muted, background = t.bg, onBackground = t.text, surface = t.surface, onSurface = t.text,
            surfaceVariant = t.surfaceAlt, onSurfaceVariant = t.muted, outline = t.outline, outlineVariant = t.outline,
            error = t.danger, errorContainer = t.dangerSoft, surfaceContainer = t.surface, surfaceContainerHigh = t.surface,
            surfaceContainerLow = t.surface, surfaceContainerHighest = t.surfaceAlt, surfaceContainerLowest = t.bg,
        )
    } else {
        lightColorScheme(
            primary = t.accent, onPrimary = t.onAccent, primaryContainer = t.accentSoft, onPrimaryContainer = t.text,
            secondary = t.muted, background = t.bg, onBackground = t.text, surface = t.surface, onSurface = t.text,
            surfaceVariant = t.surfaceAlt, onSurfaceVariant = t.muted, outline = t.outline, outlineVariant = t.outline,
            error = t.danger, errorContainer = t.dangerSoft, surfaceContainer = t.surface, surfaceContainerHigh = t.surface,
            surfaceContainerLow = t.surface, surfaceContainerHighest = t.surfaceAlt, surfaceContainerLowest = t.bg,
        )
    }
    CompositionLocalProvider(LocalTokens provides t) {
        MaterialTheme(
            colorScheme = scheme,
            typography = typography(t),
            shapes = Shapes(
                extraSmall = RoundedCornerShape(8.dp), small = RoundedCornerShape(12.dp), medium = RoundedCornerShape(16.dp),
                large = RoundedCornerShape(22.dp), extraLarge = RoundedCornerShape(28.dp),
            ),
            content = content,
        )
    }
}
