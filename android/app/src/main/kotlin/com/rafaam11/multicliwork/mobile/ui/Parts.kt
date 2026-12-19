package com.rafaam11.multicliwork.mobile.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.remote.HostView
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwIcons
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@Composable
fun StatusDot(color: Color) {
    Box(Modifier.size(8.dp).background(color, CircleShape))
}

/** The agent's mark beside a session name: Claude's brand colour, Codex in the text colour, others quiet. */
@Composable
fun AgentMark(kind: String?) {
    val color = when (kind) {
        "claude" -> Color(0xFFD97757)
        "codex" -> Mcw.colors.text
        else -> Mcw.colors.quiet
    }
    Box(Modifier.size(12.dp).background(color, RoundedCornerShape(3.dp)))
}

/** A small bordered tag, as the PC name on a card. */
@Composable
fun Tag(text: String) {
    Box(Modifier.border(1.dp, Mcw.colors.line, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 1.dp)) {
        Text(text, style = Mcw.type.caption, color = Mcw.colors.muted)
    }
}

/** "전체 PC ▾": shows every PC or one. */
@Composable
fun HostFilterChip(hosts: List<HostView>, selected: String?, onSelect: (String?) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.height(28.dp).border(1.dp, Mcw.colors.line, RoundedCornerShape(14.dp)).clickable(role = Role.Button) { open = true }
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(hosts.firstOrNull { it.hostId == selected }?.name ?: "전체 PC", style = Mcw.type.secondary, color = Mcw.colors.muted)
            Icon(McwIcons.ChevronDown, contentDescription = null, tint = Mcw.colors.muted, modifier = Modifier.size(14.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            DropdownMenuItem(text = { Text("전체 PC") }, onClick = { open = false; onSelect(null) })
            for (host in hosts) DropdownMenuItem(text = { Text(host.name) }, onClick = { open = false; onSelect(host.hostId) })
        }
    }
}

private val CLOCK = DateTimeFormatter.ofPattern("HH:mm")

fun clock(epochMs: Long): String = CLOCK.format(Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()))

/** How a PC's section header describes its link. */
fun linkText(host: HostView): String {
    val last = host.receivedAtMs?.let { " · 지난 목록 ${clock(it)}" } ?: ""
    return when (host.link) {
        HostLink.State.OPEN -> "연결됨"
        HostLink.State.CONNECTING -> if (host.fromCache) "연결 중$last" else "연결 중"
        HostLink.State.RETRYING, HostLink.State.STOPPED -> "연결 안 됨$last"
    }
}

fun epochMs(iso: String?): Long? = iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() }
