package com.rafaam11.multicliwork.mobile.ui.read

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw

/** The markdown the agents write in: headings, lists, tables, code, quotes, and inline marks. Anything else stays text. */
sealed interface Block {
    data class Heading(val level: Int, val text: String) : Block
    data class Paragraph(val text: String) : Block
    data class Item(val depth: Int, val marker: String, val text: String) : Block
    data class Code(val text: String) : Block
    data class Quote(val text: String) : Block
    data class Table(val rows: List<List<String>>) : Block
    data object Rule : Block
}

private val HEADING = Regex("^ {0,3}(#{1,6})\\s+(.*?)\\s*#*\\s*$")
private val ITEM = Regex("^(\\s*)([-*+]|\\d{1,3}[.)])\\s+(.*)$")
private val FENCE = Regex("^\\s*(`{3,}|~{3,}).*$")
private val RULE = Regex("^ {0,3}([-*_])(\\s*\\1){2,}\\s*$")
private val TABLE_RULE = Regex("^\\s*\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)*\\|?\\s*$")

fun parseMarkdown(source: String): List<Block> {
    val lines = source.replace("\r\n", "\n").split("\n")
    val blocks = mutableListOf<Block>()
    var index = 0
    while (index < lines.size) {
        val line = lines[index]
        val fence = FENCE.matchEntire(line)
        val item = ITEM.matchEntire(line)
        when {
            line.isBlank() -> index++
            fence != null -> {
                val mark = fence.groupValues[1]
                val body = lines.drop(index + 1).takeWhile { !(it.trim().startsWith(mark) && it.trim().all { c -> c == mark[0] }) }
                blocks += Block.Code(body.joinToString("\n").trimIndent())
                index += body.size + 2
            }
            HEADING.matches(line) -> {
                val (marks, text) = HEADING.matchEntire(line)!!.destructured
                blocks += Block.Heading(marks.length, text)
                index++
            }
            RULE.matches(line) -> { blocks += Block.Rule; index++ }
            isTable(lines, index) -> {
                val body = lines.drop(index + 2).takeWhile { it.isNotBlank() && '|' in it }
                val header = cells(line)
                blocks += Block.Table((listOf(header) + body.map(::cells)).map { row -> List(header.size) { row.getOrElse(it) { "" } } })
                index += body.size + 2
            }
            line.trimStart().startsWith(">") -> {
                val body = lines.drop(index).takeWhile { it.trimStart().startsWith(">") }
                blocks += Block.Quote(body.joinToString("\n") { it.trimStart().removePrefix(">").removePrefix(" ") })
                index += body.size
            }
            item != null -> {
                val (indent, marker, text) = item.destructured
                // An indented line that starts nothing of its own continues the item.
                val rest = lines.drop(index + 1).takeWhile { it.startsWith("  ") && it.isNotBlank() && !starts(it) }
                val depth = (indent.replace("\t", "    ").length / 2).coerceAtMost(3)
                blocks += Block.Item(depth, if (marker[0].isDigit()) marker else "•", (listOf(text) + rest.map(String::trim)).joinToString("\n"))
                index += rest.size + 1
            }
            else -> {
                var end = index + 1
                while (end < lines.size && lines[end].isNotBlank() && !starts(lines[end]) && !isTable(lines, end)) end++
                blocks += Block.Paragraph(lines.subList(index, end).joinToString("\n") { it.trim() })
                index = end
            }
        }
    }
    return blocks
}

private fun starts(line: String) =
    FENCE.matches(line) || HEADING.matches(line) || RULE.matches(line) || ITEM.matches(line) || line.trimStart().startsWith(">")

private fun isTable(lines: List<String>, index: Int) =
    '|' in lines[index] && index + 1 < lines.size && '|' in lines[index + 1] && TABLE_RULE.matches(lines[index + 1])

private fun cells(line: String): List<String> =
    line.trim().removePrefix("|").removeSuffix("|").split(Regex("(?<!\\\\)\\|")).map { it.trim().replace("\\|", "|") }

data class Span(val text: String, val bold: Boolean = false, val italic: Boolean = false, val code: Boolean = false, val url: String? = null)

private val INLINE = Regex("`([^`\\n]+)`|\\*\\*(.+?)\\*\\*|\\[([^\\]\\n]+)]\\((https?://[^)\\s]+)\\)|(?<![*\\w])\\*([^*\\s][^*\\n]*)\\*(?![*\\w])")

fun parseInline(text: String, base: Span = Span("")): List<Span> {
    val spans = mutableListOf<Span>()
    var from = 0
    for (match in INLINE.findAll(text)) {
        if (match.range.first > from) spans += base.copy(text = text.substring(from, match.range.first))
        val (code, bold, label, url, italic) = match.destructured
        when {
            code.isNotEmpty() -> spans += base.copy(text = code, code = true)
            bold.isNotEmpty() -> spans += parseInline(bold, base.copy(bold = true))
            label.isNotEmpty() -> spans += parseInline(label, base.copy(url = url))
            else -> spans += parseInline(italic, base.copy(italic = true))
        }
        from = match.range.last + 1
    }
    if (from < text.length) spans += base.copy(text = text.substring(from))
    return spans
}

@Composable
private fun inline(text: String): AnnotatedString {
    val codeColor = Mcw.colors.hover
    val linkColor = Mcw.colors.blue
    return remember(text, codeColor, linkColor) {
        buildAnnotatedString {
            for (span in parseInline(text)) {
                val style = SpanStyle(
                    fontWeight = if (span.bold) FontWeight.SemiBold else null,
                    fontStyle = if (span.italic) FontStyle.Italic else null,
                    fontFamily = if (span.code) FontFamily.Monospace else null,
                    fontSize = if (span.code) 0.88.em else TextUnit.Unspecified,
                    background = if (span.code) codeColor else Color.Unspecified,
                )
                if (span.url == null) withStyle(style) { append(span.text) }
                else withLink(LinkAnnotation.Url(span.url, TextLinkStyles(style.copy(color = linkColor)))) { append(span.text) }
            }
        }
    }
}

@Composable
fun Markdown(source: String, modifier: Modifier = Modifier) {
    val blocks = remember(source) { parseMarkdown(source) }
    val text = Mcw.colors.text
    Column(modifier, verticalArrangement = Arrangement.spacedBy(7.dp)) {
        for (block in blocks) when (block) {
            is Block.Heading -> Text(inline(block.text), style = if (block.level <= 2) Mcw.type.title else Mcw.type.panel, color = text, modifier = Modifier.padding(top = 3.dp))
            is Block.Paragraph -> Text(inline(block.text), style = Mcw.type.read, color = text)
            is Block.Item -> Row(Modifier.padding(start = (block.depth * 14).dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(block.marker, style = Mcw.type.read, color = Mcw.colors.muted, modifier = Modifier.widthIn(min = 10.dp).alignByBaseline())
                Text(inline(block.text), style = Mcw.type.read, color = text, modifier = Modifier.alignByBaseline())
            }
            is Block.Code -> Box(
                Modifier.fillMaxWidth().background(Mcw.colors.sidebar, RoundedCornerShape(6.dp)).border(1.dp, Mcw.colors.line, RoundedCornerShape(6.dp))
                    .horizontalScroll(rememberScrollState()).padding(horizontal = 9.dp, vertical = 7.dp),
            ) { Text(block.text, style = Mcw.type.mono, color = text, softWrap = false) }
            is Block.Quote -> Row(Modifier.height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Box(Modifier.width(3.dp).fillMaxHeight().background(Mcw.colors.lineStrong))
                Text(inline(block.text), style = Mcw.type.read, color = Mcw.colors.muted)
            }
            is Block.Table -> Table(block.rows)
            Block.Rule -> Box(Modifier.fillMaxWidth().height(1.dp).background(Mcw.colors.line))
        }
    }
}

/** Columns as wide as their text up to a limit, then wrapped; a table wider than the screen slides sideways. */
@Composable
private fun Table(rows: List<List<String>>) {
    val columns = rows.first().size
    Box(Modifier.horizontalScroll(rememberScrollState()).border(1.dp, Mcw.colors.line)) {
        Layout(content = {
            rows.forEachIndexed { index, row ->
                for (cell in row) Text(
                    inline(cell), style = if (index == 0) Mcw.type.uiStrong else Mcw.type.ui, color = Mcw.colors.text,
                    modifier = Modifier.background(if (index == 0) Mcw.colors.sidebar else Color.Transparent).border(0.5.dp, Mcw.colors.line).padding(horizontal = 8.dp, vertical = 5.dp),
                )
            }
        }) { cells, _ ->
            val limit = 240.dp.roundToPx()
            val grid = cells.chunked(columns)
            val widths = List(columns) { column -> grid.maxOf { it[column].maxIntrinsicWidth(Constraints.Infinity) }.coerceAtMost(limit) }
            val heights = grid.map { row -> row.withIndex().maxOf { (column, cell) -> cell.maxIntrinsicHeight(widths[column]) } }
            val placed = grid.mapIndexed { y, row -> row.mapIndexed { x, cell -> cell.measure(Constraints.fixed(widths[x], heights[y])) } }
            layout(widths.sum(), heights.sum()) {
                var top = 0
                placed.forEachIndexed { y, row ->
                    var left = 0
                    row.forEachIndexed { x, cell -> cell.place(left, top); left += widths[x] }
                    top += heights[y]
                }
            }
        }
    }
}
