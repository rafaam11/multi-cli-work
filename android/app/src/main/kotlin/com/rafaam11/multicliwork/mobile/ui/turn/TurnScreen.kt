package com.rafaam11.multicliwork.mobile.ui.turn

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.answerKey
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.HostFilterChip
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.linkText
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import kotlinx.serialization.json.JsonObject

/** How long an answered session's result stays on 내 차례 after it stops waiting. */
private const val ANSWERED_SHOWN_MS = 2 * 60_000L

/**
 * 내 차례: every PC's sessions waiting for approval or input, longest waiting first, each a card that can answer.
 * PCs that are not connected say so at the top; their last cards stay, with the buttons off.
 */
@Composable
fun TurnScreen(
    board: Board,
    hostFilter: String?,
    onFilter: (String?) -> Unit,
    answers: Map<String, AnswerState>,
    nowMs: Long,
    onSend: (WaitingItem, JsonObject) -> Unit,
    onOpen: (WaitingItem) -> Unit,
    onTerminal: (WaitingItem) -> Unit,
    menu: @Composable () -> Unit,
) {
    val waiting = board.waiting(hostFilter)
    val waitingKeys = waiting.map { answerKey(it.host.hostId, it.session.id, it.session.attention?.generation) }.toSet()
    val answered = answers.filter { (key, state) -> key !in waitingKeys && !state.sending && nowMs - state.atMs < ANSWERED_SHOWN_MS }.values.toList()
    val offline = board.hosts.filter { (hostFilter == null || it.hostId == hostFilter) && it.link != HostLink.State.OPEN }
    Column(Modifier.fillMaxSize()) {
        ScreenHeader("내 차례", subtitle = waiting.size.toString()) {
            HostFilterChip(board.hosts, hostFilter, onFilter)
            menu()
        }
        if (board.hosts.isEmpty()) {
            Empty("PC가 없습니다 — ⋯ 메뉴의 PC 관리에서 추가하세요")
            return@Column
        }
        LazyColumn(contentPadding = PaddingValues(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxSize()) {
            items(offline, key = { "offline/${it.hostId}" }) { host ->
                Text("${host.name} · ${linkText(host)}", style = Mcw.type.secondary, color = Mcw.colors.quiet, modifier = Modifier.padding(horizontal = 4.dp))
            }
            items(waiting, key = { "${it.host.hostId}/${it.session.id}" }) { item ->
                val key = answerKey(item.host.hostId, item.session.id, item.session.attention?.generation)
                WaitingCard(item, nowMs, answers[key], onSend = { onSend(item, it) }, onOpen = { onOpen(item) }, onTerminal = { onTerminal(item) })
            }
            items(answered, key = { "answered/${it.hostName}/${it.title}/${it.atMs}" }) { AnsweredRow(it) }
            if (waiting.isEmpty() && answered.isEmpty()) item { Empty("지금 답할 일이 없습니다") }
        }
    }
}

@Composable
private fun Empty(text: String) {
    Box(Modifier.fillMaxWidth().padding(vertical = 40.dp, horizontal = 20.dp), contentAlignment = Alignment.Center) {
        Text(text, style = Mcw.type.ui, color = Mcw.colors.quiet)
    }
}
