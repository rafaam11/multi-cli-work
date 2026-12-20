package com.rafaam11.multicliwork.mobile.ui.sessions

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.ui.AgentMark
import com.rafaam11.multicliwork.mobile.ui.HostFilterChip
import com.rafaam11.multicliwork.mobile.ui.IconAction
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.StatusDot
import com.rafaam11.multicliwork.mobile.ui.cards.ago
import com.rafaam11.multicliwork.mobile.ui.epochMs
import com.rafaam11.multicliwork.mobile.ui.linkText
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwIcons
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize
import com.rafaam11.multicliwork.mobile.ui.theme.statusColor

/** 세션: every PC's sessions in dense one-line rows, by PC then project. */
@Composable
fun SessionsScreen(
    board: Board,
    hostFilter: String?,
    onFilter: (String?) -> Unit,
    nowMs: Long,
    wide: Boolean,
    selected: Pair<String, String>?,
    onOpen: (hostId: String, sessionId: String) -> Unit,
    onNew: () -> Unit,
    menu: @Composable () -> Unit,
) {
    val sections = sessionSections(board, hostFilter)
    Column(Modifier.fillMaxSize()) {
        ScreenHeader("세션") {
            HostFilterChip(board.hosts, hostFilter, onFilter)
            IconAction(McwIcons.Plus, "새 세션", onNew)
            menu()
        }
        LazyColumn(Modifier.fillMaxSize()) {
            for (section in sections) {
                item(key = "host/${section.host.hostId}") {
                    Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(section.host.name, style = Mcw.type.captionStrong, color = Mcw.colors.quiet, modifier = Modifier.weight(1f))
                        Text(linkText(section.host), style = Mcw.type.caption,
                            color = if (section.host.link == HostLink.State.OPEN) Mcw.colors.quiet else Mcw.colors.red)
                    }
                }
                if (section.groups.isEmpty()) item(key = "empty/${section.host.hostId}") {
                    Text(if (section.host.link == HostLink.State.OPEN) "세션이 없습니다" else "목록을 아직 받지 못했습니다",
                        style = Mcw.type.caption, color = Mcw.colors.muted, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp))
                }
                for (group in section.groups) {
                    item(key = "group/${section.host.hostId}/${group.kind.name}/${group.title}") {
                        Text(group.title, style = Mcw.type.caption, color = Mcw.colors.muted, modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 6.dp, bottom = 2.dp))
                    }
                    for (session in group.sessions) {
                        item(key = "${section.host.hostId}/${session.id}") {
                            SessionRow(session, nowMs, wide, selected == section.host.hostId to session.id) { onOpen(section.host.hostId, session.id) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SessionRow(session: SessionSummary, nowMs: Long, wide: Boolean, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().height(if (wide) McwSize.rowWide else McwSize.rowCompact)
            .background(if (selected) Mcw.colors.hover else Color.Transparent)
            .clickable(role = Role.Button, onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        StatusDot(statusColor(session.status))
        AgentMark(session.kind)
        Text(session.label, style = Mcw.type.ui, color = Mcw.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Text(session.turn?.prompt ?: "", style = Mcw.type.secondary, color = Mcw.colors.quiet, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Box { epochMs(session.updatedAt)?.let { Text(ago(it, nowMs), style = Mcw.type.caption, color = Mcw.colors.quiet) } }
    }
}
