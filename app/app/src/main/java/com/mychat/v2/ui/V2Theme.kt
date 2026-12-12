package com.mychat.v2.ui

import androidx.compose.foundation.isSystemInDarkTheme
import android.app.Activity
import android.content.Context
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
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
 * v2 设计系统：参照 Apple Human Interface Guidelines 的系统色——白底 / 纯黑底，系统蓝强调色，
 * 分组灰作次级底色，发丝细的分隔线；明暗两套。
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
    val onUserBubble: Color,
    val code: Color,
    val inlineCode: Color,
    val success: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
)

private val Light = Tokens(
    bg = Color(0xFFFFFFFF),
    surface = Color(0xFFFFFFFF),
    surfaceAlt = Color(0xFFF2F2F7),   // systemGray6 / 分组底色
    outline = Color(0xFFE5E5EA),      // systemGray5，发丝分隔线
    text = Color(0xFF1D1D1F),
    muted = Color(0xFF6E6E73),        // secondaryLabel
    faint = Color(0xFFAEAEB2),        // tertiaryLabel
    accent = Color(0xFF007AFF),       // systemBlue
    onAccent = Color.White,
    accentSoft = Color(0xFFE8F1FF),
    userBubble = Color(0xFF007AFF),
    onUserBubble = Color.White,
    code = Color(0xFFF2F2F7),
    inlineCode = Color(0xFF5856D6),   // systemIndigo，和蓝色链接区分开
    success = Color(0xFF34C759),
    warning = Color(0xFFFF9500),
    warningSoft = Color(0xFFFFF4E5),
    danger = Color(0xFFFF3B30),
    dangerSoft = Color(0xFFFFEBEA),
)

private val Dark = Tokens(
    bg = Color(0xFF000000),
    surface = Color(0xFF1C1C1E),
    surfaceAlt = Color(0xFF2C2C2E),
    outline = Color(0xFF38383A),
    text = Color(0xFFF5F5F7),
    muted = Color(0xFF98989D),
    faint = Color(0xFF636366),
    accent = Color(0xFF0A84FF),
    onAccent = Color.White,
    accentSoft = Color(0xFF0B2A4A),
    userBubble = Color(0xFF0A84FF),
    onUserBubble = Color.White,
    code = Color(0xFF1C1C1E),
    inlineCode = Color(0xFF9D9BFF),
    success = Color(0xFF30D158),
    warning = Color(0xFFFF9F0A),
    warningSoft = Color(0xFF3A2A10),
    danger = Color(0xFFFF453A),
    dangerSoft = Color(0xFF3A1A18),
)

val LocalTokens = staticCompositionLocalOf { Light }

/** 组件里用 `T.accent` 这样取色 */
val T: Tokens @Composable get() = LocalTokens.current

val Mono = FontFamily.Monospace

/**
 * 字号阶梯，参照 iOS 动态字体（Large Title 34 / Title 22 / Headline 17 / Body 17 / Subhead 15 / Footnote 13 / Caption 12），
 * 正文为中文缩到 16 并放宽到约 1.6 倍行高；字重只用 Regular / Medium / SemiBold 三档，中文不用负字距。
 */
private fun typography(t: Tokens) = Typography(
    displaySmall = TextStyle(fontSize = 30.sp, lineHeight = 38.sp, fontWeight = FontWeight.Bold, color = t.text),
    headlineMedium = TextStyle(fontSize = 24.sp, lineHeight = 32.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    headlineSmall = TextStyle(fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    titleLarge = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold, color = t.text),
    titleMedium = TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium, color = t.text),
    titleSmall = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, color = t.text),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 26.sp, color = t.text),
    bodyMedium = TextStyle(fontSize = 15.sp, lineHeight = 22.sp, color = t.text),
    bodySmall = TextStyle(fontSize = 13.sp, lineHeight = 19.sp, color = t.muted),
    labelLarge = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
    labelMedium = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium, color = t.muted),
    labelSmall = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Normal, color = t.faint),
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

/** 外观：跟随系统 / 浅色 / 深色。存在 SharedPreferences，改了立即生效 */
enum class Appearance(val key: String, val label: String) {
    System("system", "跟随系统"), Light("light", "浅色"), Dark("dark", "深色");

    companion object {
        private const val PREFS = "mychat_v2_ui"
        private const val KEY = "appearance"
        private var state: MutableStateFlow<Appearance>? = null

        fun flow(ctx: Context): StateFlow<Appearance> = state ?: MutableStateFlow(
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null).let { k -> entries.firstOrNull { it.key == k } ?: System },
        ).also { state = it }

        fun set(ctx: Context, a: Appearance) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, a.key).apply()
            (state ?: flow(ctx) as MutableStateFlow).value = a
        }
    }
}

/** 聊天正文字号（2026-12-12，2.1.9）：只缩放消息正文（助手回复、自己的气泡），不动界面文字。存本机、立即生效 */
enum class TextSize(val key: String, val label: String, val scale: Float) {
    Small("small", "小", 0.8f), Standard("standard", "标准", 1f), Large("large", "大", 1.5f), XLarge("xlarge", "特大", 2.25f);

    companion object {
        private const val PREFS = "mychat_v2_ui"
        private const val KEY = "text_size"
        private var state: MutableStateFlow<TextSize>? = null

        fun flow(ctx: Context): StateFlow<TextSize> = state ?: MutableStateFlow(
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null).let { k -> entries.firstOrNull { it.key == k } ?: Standard },
        ).also { state = it }

        fun set(ctx: Context, s: TextSize) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, s.key).apply()
            (state ?: flow(ctx) as MutableStateFlow).value = s
        }
    }
}

/** 当前正文字号倍数 */
val LocalTextScale = compositionLocalOf { 1f }

@Composable
fun V2Theme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val t = if (dark) Dark else Light
    // 状态栏、导航栏图标颜色跟随 App 的深浅（enableEdgeToEdge 只按系统设置决定，手动选了深色 / 浅色时会看不清）
    val view = LocalView.current
    if (!view.isInEditMode) SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }
    val scheme = if (dark) {
        darkColorScheme(
            primary = t.accent, onPrimary = t.onAccent, primaryContainer = t.accentSoft, onPrimaryContainer = t.text,
            secondary = t.muted, background = t.bg, onBackground = t.text, surface = t.surface, onSurface = t.text,
            surfaceVariant = t.surfaceAlt, onSurfaceVariant = t.muted, outline = t.outline, outlineVariant = t.outline,
            error = t.danger, errorContainer = t.dangerSoft, surfaceContainer = t.surface, surfaceContainerHigh = t.surface,
            surfaceContainerLow = t.surface, surfaceContainerHighest = t.surfaceAlt, surfaceContainerLowest = t.bg,
            surfaceTint = t.surface, // 不按高度叠加强调色（对话框、底部面板保持纯白 / 纯黑，iOS 风格）
        )
    } else {
        lightColorScheme(
            primary = t.accent, onPrimary = t.onAccent, primaryContainer = t.accentSoft, onPrimaryContainer = t.text,
            secondary = t.muted, background = t.bg, onBackground = t.text, surface = t.surface, onSurface = t.text,
            surfaceVariant = t.surfaceAlt, onSurfaceVariant = t.muted, outline = t.outline, outlineVariant = t.outline,
            error = t.danger, errorContainer = t.dangerSoft, surfaceContainer = t.surface, surfaceContainerHigh = t.surface,
            surfaceContainerLow = t.surface, surfaceContainerHighest = t.surfaceAlt, surfaceContainerLowest = t.bg,
            surfaceTint = t.surface, // 不按高度叠加强调色（对话框、底部面板保持纯白 / 纯黑，iOS 风格）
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
