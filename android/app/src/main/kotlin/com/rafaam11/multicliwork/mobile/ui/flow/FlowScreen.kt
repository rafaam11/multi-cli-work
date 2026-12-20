package com.rafaam11.multicliwork.mobile.ui.flow

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.rafaam11.multicliwork.mobile.data.Host
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.HostView
import com.rafaam11.multicliwork.mobile.ui.Placeholder
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.linkText
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwIcons

const val FLOW_CAPABILITY = "flow-v1"

/** Picks which paired PC the Flow tab shows: explicit selection, else first open flow-v1 PC, else first open, else first paired. */
fun pickFlowHost(hosts: List<HostView>, selectedHostId: String?): HostView? {
    if (hosts.isEmpty()) return null
    selectedHostId?.let { id -> hosts.firstOrNull { it.hostId == id }?.let { return it } }
    return hosts.firstOrNull { it.link == HostLink.State.OPEN && FLOW_CAPABILITY in it.capabilities }
        ?: hosts.firstOrNull { it.link == HostLink.State.OPEN }
        ?: hosts.first()
}

/**
 * Native Flow tab embedding the selected PC's `?ui=flow` graph. Tapping a session inside the graph calls
 * `McwShell.openSession(sessionId)` so the native ReadScreen opens directly.
 */
@Composable
fun FlowScreen(
    board: Board,
    hosts: List<Host>,
    selectedHostId: String?,
    onSelectHost: (String) -> Unit,
    views: FlowViews,
    menu: @Composable () -> Unit,
) {
    val activeView = pickFlowHost(board.hosts, selectedHostId)
    val activeHost = activeView?.let { v -> hosts.firstOrNull { it.hostId == v.hostId } }

    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            title = "흐름",
            subtitle = activeView?.takeIf { board.hosts.size == 1 }?.let { "${it.name} · ${linkText(it)}" },
            actions = {
                if (board.hosts.size > 1 && activeView != null) {
                    FlowHostPicker(board.hosts, activeView.hostId, onSelectHost)
                }
                menu()
            },
        )
        when {
            activeView == null || activeHost == null -> Placeholder("연결된 PC가 없습니다. 메뉴에서 PC를 추가하세요.")
            activeView.link == HostLink.State.OPEN && FLOW_CAPABILITY !in activeView.capabilities ->
                Placeholder("이 PC는 흐름 보기를 지원하지 않습니다. PC를 업데이트하세요.")
            else -> {
                val view = remember(activeHost) { views.viewFor(activeHost) }
                DisposableEffect(activeHost.hostId) {
                    views.setOnScreen(activeHost.hostId, true)
                    onDispose { views.setOnScreen(activeHost.hostId, false) }
                }
                AndroidView(
                    factory = { context -> FrameLayout(context) },
                    update = { container ->
                        if (view.parent !== container) {
                            (view.parent as? ViewGroup)?.removeView(view)
                            container.removeAllViews()
                            container.addView(
                                view,
                                FrameLayout.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                ),
                            )
                        }
                    },
                    onRelease = { container -> container.removeAllViews() },
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }
}

@Composable
private fun FlowHostPicker(hosts: List<HostView>, currentHostId: String, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val current = hosts.firstOrNull { it.hostId == currentHostId }
    Box {
        Row(
            Modifier
                .height(28.dp)
                .border(1.dp, Mcw.colors.line, RoundedCornerShape(14.dp))
                .clickable(role = Role.Button) { open = true }
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(current?.name ?: "PC 선택", style = Mcw.type.secondary, color = Mcw.colors.muted)
            Icon(McwIcons.ChevronDown, contentDescription = null, tint = Mcw.colors.muted, modifier = Modifier.size(14.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for (host in hosts) {
                DropdownMenuItem(
                    text = { Text("${host.name} (${linkText(host)})") },
                    onClick = {
                        open = false
                        onSelect(host.hostId)
                    },
                )
            }
        }
    }
}
