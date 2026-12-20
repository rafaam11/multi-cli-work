package com.rafaam11.multicliwork.mobile.ui.read

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.answerKey
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.isWaiting
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.Requests
import com.rafaam11.multicliwork.mobile.remote.Turn
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.Divider
import com.rafaam11.multicliwork.mobile.ui.Placeholder
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.cards.ChoiceDraft
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.turn.AnswerArea
import com.rafaam11.multicliwork.mobile.ui.turn.CardButton
import com.rafaam11.multicliwork.mobile.ui.turn.Code
import kotlinx.serialization.json.JsonObject

private val STATUS_WORDS = mapOf(
    "working" to "작업 중", "starting" to "시작 중", "awaiting-approval" to "승인 대기", "awaiting-input" to "입력 대기",
    "idle" to "대기", "exited" to "끝남", "error" to "오류",
)

/**
 * A session read in the phone's own type: what was asked, the last reply, and what it waits for, with the card's
 * buttons and the terminal at the bottom. The list's preview shows at once; the whole turn replaces it when the PC
 * sends it (asked again whenever the turn changes).
 */
@Composable
fun ReadScreen(
    board: Board,
    hostId: String,
    sessionId: String,
    requests: Requests,
    answers: Map<String, AnswerState>,
    choiceDrafts: Map<String, ChoiceDraft> = emptyMap(),
    onChoiceDraft: (String, ChoiceDraft) -> Unit = { _, _ -> },
    onMarkSeen: (hostId: String, sessionId: String, generation: Long?) -> Unit = { _, _, _ -> },
    wide: Boolean,
    onBack: () -> Unit,
    onTerminal: () -> Unit,
    onSend: (WaitingItem, JsonObject) -> Unit,
) {
    val host = board.host(hostId)
    val session = board.session(hostId, sessionId)
    if (host == null || session == null) {
        Column(Modifier.fillMaxSize()) {
            ScreenHeader("세션", onBack = onBack)
            Placeholder("이 세션은 더 없습니다")
        }
        return
    }
    var turn by remember(hostId, sessionId) { mutableStateOf<Turn?>(null) }
    var seenNoGen by remember(hostId, sessionId) { mutableStateOf(false) }
    LaunchedEffect(hostId, sessionId, session.attention?.generation, session.attention?.seenThrough, host.link) {
        if (host.link != HostLink.State.OPEN) return@LaunchedEffect
        val attention = session.attention
        if (attention != null) {
            if (attention.seenThrough < attention.generation) onMarkSeen(hostId, sessionId, attention.generation)
        } else if (!seenNoGen) {
            seenNoGen = true
            onMarkSeen(hostId, sessionId, null)
        }
    }
    LaunchedEffect(hostId, sessionId, session.turn?.promptAt, session.turn?.replyAt, host.link) {
        if (host.link == HostLink.State.OPEN && "turns-v1" in host.capabilities) requests.turn(hostId, sessionId)?.let { turn = it }
    }
    val prompt = turn?.prompt?.text ?: session.turn?.prompt
    val reply = turn?.reply?.text ?: session.turn?.reply
    val pending = session.pending
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            session.label,
            subtitle = listOfNotNull(STATUS_WORDS[session.status] ?: session.status, session.projectName, host.name).joinToString(" · "),
            onBack = if (wide) null else onBack,
        )
        SelectionContainer(Modifier.weight(1f)) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Section("내가 시킨 것", prompt ?: "기록이 없습니다", muted = true)
                Section("마지막 답", reply ?: if (session.status == "working") "작업 중입니다…" else "기록이 없습니다")
                if (session.status == "awaiting-approval" && pending != null) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            when (pending.kind) { PendingKind.QUESTION -> "질문"; PendingKind.PLAN -> "계획"; PendingKind.PERMISSION -> "승인 요청" },
                            style = Mcw.type.captionStrong, color = Mcw.colors.amber,
                        )
                        when (pending.kind) {
                            PendingKind.PERMISSION -> pending.summary?.let { Code(pending.tool, it) }
                            PendingKind.QUESTION -> for (question in pending.questions) {
                                Text(question.question, style = Mcw.type.read, color = Mcw.colors.text)
                                question.options.forEachIndexed { index, option ->
                                    Text("${index + 1}. ${option.label}${if (option.description.isBlank()) "" else " — ${option.description}"}",
                                        style = Mcw.type.ui, color = Mcw.colors.muted)
                                }
                            }
                            PendingKind.PLAN -> Text(pending.plan ?: "", style = Mcw.type.read, color = Mcw.colors.text)
                        }
                        if (pending.truncated) Text("내용이 길어 잘렸습니다 — 터미널에서 확인하세요", style = Mcw.type.caption, color = Mcw.colors.quiet)
                    }
                }
            }
        }
        Divider(vertical = false)
        if (isWaiting(session.status)) {
            val item = WaitingItem(host, session, 0)
            AnswerArea(item, answers[answerKey(hostId, sessionId, session.attention?.generation)], choiceDrafts, onChoiceDraft, { onSend(item, it) }, onTerminal)
        } else {
            Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                CardButton("터미널", modifier = Modifier.fillMaxWidth(), onClick = onTerminal)
            }
        }
    }
}

@Composable
private fun Section(title: String, body: String, muted: Boolean = false) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = Mcw.type.captionStrong, color = Mcw.colors.quiet)
        Text(body, style = Mcw.type.read, color = if (muted) Mcw.colors.muted else Mcw.colors.text)
    }
}
