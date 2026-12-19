package com.rafaam11.multicliwork.mobile.ui.sessions

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.Requests
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.turn.CardButton
import kotlinx.coroutines.launch

/**
 * A new session: the PC (skipped when one is connected), then the folder and the agent from the PC's catalog.
 * When the PC starts it, the session's terminal opens.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewSessionSheet(board: Board, requests: Requests, onCreated: (hostId: String, sessionId: String) -> Unit, onDismiss: () -> Unit) {
    val online = board.hosts.filter { it.link == HostLink.State.OPEN }
    var hostId by remember { mutableStateOf(online.singleOrNull()?.hostId) }
    var catalog by remember { mutableStateOf<StatusMessage.Catalog?>(null) }
    var projectId by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(hostId) {
        val chosen = hostId ?: return@LaunchedEffect
        catalog = null
        message = null
        catalog = requests.catalog(chosen) ?: run { message = "PC가 폴더 목록을 보내지 않았습니다"; null }
    }
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = Mcw.colors.surface) {
        Column(Modifier.fillMaxWidth().heightIn(max = 520.dp).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("새 세션", style = Mcw.type.title, color = Mcw.colors.text)
            val step = when {
                online.isEmpty() -> "연결된 PC가 없습니다"
                hostId == null -> "PC를 고르세요"
                catalog == null -> message ?: "불러오는 중…"
                projectId == null -> "폴더를 고르세요"
                else -> "에이전트를 고르세요"
            }
            Text(step, style = Mcw.type.secondary, color = Mcw.colors.muted)
            when {
                hostId == null -> for (host in online) Choice(host.name) { hostId = host.hostId }
                catalog != null && projectId == null -> for ((id, name) in catalog!!.projects) Choice(name) { projectId = id }
                catalog != null -> for ((kind, label) in catalog!!.agents) Choice(label, enabled = !busy) {
                    busy = true
                    scope.launch {
                        val result = requests.create(hostId!!, projectId!!, kind)
                        busy = false
                        if (result.sessionId != null) onCreated(hostId!!, result.sessionId) else message = result.error ?: "세션을 띄우지 못했습니다"
                    }
                }
            }
            if (projectId != null && message != null) Text(message!!, style = Mcw.type.secondaryStrong, color = Mcw.colors.red)
            CardButton("닫기", modifier = Modifier.fillMaxWidth(), onClick = onDismiss)
        }
    }
}

@Composable
private fun Choice(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Text(
        label, style = Mcw.type.ui, color = if (enabled) Mcw.colors.text else Mcw.colors.quiet,
        modifier = Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(vertical = 12.dp, horizontal = 4.dp),
    )
}
