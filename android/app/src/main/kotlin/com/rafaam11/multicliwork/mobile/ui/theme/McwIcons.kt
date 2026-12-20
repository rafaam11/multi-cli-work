package com.rafaam11.multicliwork.mobile.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/**
 * The lucide icons the PC app uses (lucide-react), as stroked 24×24 vectors. A tint replaces the stroke colour.
 */
object McwIcons {
    val Inbox = icon("Inbox", "M22 12h-6l-2 3h-4l-2-3H2", "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z")
    val Terminal = icon("Terminal", "m4 17 6-6-6-6", "M12 19h8")
    val Mail = icon("Mail", "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", "m22 7-10 6L2 7")
    val Flow = icon(
        "Flow",
        circle(12f, 4.5f, 2.5f),
        "m10.2 6.3-3.9 3.9",
        circle(4.5f, 12f, 2.5f),
        "M7 12h10",
        circle(19.5f, 12f, 2.5f),
        "m13.8 17.7 3.9-3.9",
        circle(12f, 19.5f, 2.5f),
    )
    val More = icon("More", circle(12f, 12f, 1f), circle(19f, 12f, 1f), circle(5f, 12f, 1f))
    val Back = icon("Back", "m12 19-7-7 7-7", "M19 12H5")
    val Plus = icon("Plus", "M5 12h14", "M12 5v14")
    val ChevronDown = icon("ChevronDown", "m6 9 6 6 6-6")
    val Check = icon("Check", "M20 6 9 17l-5-5")
    val Send = icon("Send", "m22 2-7 20-4-9-9-4z", "M22 2 11 13")
    val Close = icon("Close", "M18 6 6 18", "m6 6 12 12")

    private fun circle(cx: Float, cy: Float, r: Float) = "M${cx - r} ${cy}a$r $r 0 1 0 ${2 * r} 0a$r $r 0 1 0 ${-2 * r} 0"

    private fun icon(name: String, vararg paths: String): ImageVector {
        val builder = ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        for (path in paths) {
            builder.addPath(
                pathData = addPathNodes(path),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 1.75f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        return builder.build()
    }
}
