package com.rafaam11.multicliwork.mobile.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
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

/** The PC app's colour tokens (src/renderer/src/theme-colors.css), so the phone reads as the same product. */
@Immutable
data class McwColors(
    val bg: Color,
    val sidebar: Color,
    val surface: Color,
    val raised: Color,
    val hover: Color,
    val line: Color,
    val lineStrong: Color,
    val text: Color,
    val muted: Color,
    val quiet: Color,
    val teal: Color,
    val amber: Color,
    val blue: Color,
    val red: Color,
    val green: Color,
    val violet: Color,
    val accent: Color,
    val onAccent: Color,
    val header: Color,
)

val DarkColors = McwColors(
    bg = Color(0xFF161918), sidebar = Color(0xFF1C201F), surface = Color(0xFF202524), raised = Color(0xFF252B29),
    hover = Color(0xFF2A302E), line = Color(0xFF343B38), lineStrong = Color(0xFF46504C), text = Color(0xFFE7EBE8),
    muted = Color(0xFF9AA49F), quiet = Color(0xFF717B76), teal = Color(0xFF4FB7A4), amber = Color(0xFFD8A24A),
    blue = Color(0xFF6EA8D8), red = Color(0xFFD46A6A), green = Color(0xFF73B987), violet = Color(0xFFAA8CCC),
    accent = Color(0xFF4FB7A4), onAccent = Color(0xFF161918), header = Color(0xFF191D1C),
)

val LightColors = McwColors(
    bg = Color(0xFFFFFFFF), sidebar = Color(0xFFF6F8FA), surface = Color(0xFFFFFFFF), raised = Color(0xFFFFFFFF),
    hover = Color(0xFFEFF2F5), line = Color(0xFFD1D9E0), lineStrong = Color(0xFFAFB8C1), text = Color(0xFF1F2328),
    muted = Color(0xFF59636E), quiet = Color(0xFF636C76), teal = Color(0xFF1B7C83), amber = Color(0xFF9A6700),
    blue = Color(0xFF0969DA), red = Color(0xFFCF222E), green = Color(0xFF1A7F37), violet = Color(0xFF8250DF),
    accent = Color(0xFF0969DA), onAccent = Color(0xFFFFFFFF), header = Color(0xFFF6F8FA),
)

/** The PC app's type steps: page title 16/22 bold, panel 14/20, ui 13/18, secondary 12/16, caption 11/14; reading 14/21. */
@Immutable
data class McwType(
    val title: TextStyle = TextStyle(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
    val panel: TextStyle = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.SemiBold),
    val ui: TextStyle = TextStyle(fontSize = 13.sp, lineHeight = 18.sp),
    val uiStrong: TextStyle = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold),
    val secondary: TextStyle = TextStyle(fontSize = 12.sp, lineHeight = 16.sp),
    val secondaryStrong: TextStyle = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.SemiBold),
    val caption: TextStyle = TextStyle(fontSize = 11.sp, lineHeight = 14.sp),
    val captionStrong: TextStyle = TextStyle(fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.SemiBold),
    val read: TextStyle = TextStyle(fontSize = 14.sp, lineHeight = 21.sp),
    val mono: TextStyle = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontFamily = FontFamily.Monospace),
)

/** Sizes from the approved mockup (docs/superpowers/specs/2026-12-19-phone-native-mockup.html). */
object McwSize {
    val header = 44.dp
    val tabBar = 48.dp
    val rail = 56.dp
    val button = 44.dp
    val cardRadius = 10.dp
    val buttonRadius = 8.dp
    val rowCompact = 34.dp
    val rowWide = 30.dp
    val listMin = 260.dp
    /** The fold's open width is above this; the closed one below. */
    const val WIDE_DP = 600
}

val LocalMcwColors = staticCompositionLocalOf { DarkColors }
val LocalMcwType = staticCompositionLocalOf { McwType() }

object Mcw {
    val colors: McwColors @Composable get() = LocalMcwColors.current
    val type: McwType @Composable get() = LocalMcwType.current
}

/** Session state colours, as the PC app draws its status dots. */
@Composable
fun statusColor(status: String): Color = when (status) {
    "working", "starting" -> Mcw.colors.teal
    "awaiting-approval" -> Mcw.colors.amber
    "awaiting-input" -> Mcw.colors.violet
    "error" -> Mcw.colors.red
    else -> Mcw.colors.quiet
}

/** Follows the phone's light or dark setting. Material is only the base; screens draw with [Mcw]. */
@Composable
fun McwTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val colors = if (dark) DarkColors else LightColors
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = colors.accent, onPrimary = colors.onAccent, background = colors.bg, onBackground = colors.text,
        surface = colors.surface, onSurface = colors.text, surfaceVariant = colors.raised, onSurfaceVariant = colors.muted,
        outline = colors.line, outlineVariant = colors.line, error = colors.red,
    )
    CompositionLocalProvider(LocalMcwColors provides colors, LocalMcwType provides McwType()) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}
