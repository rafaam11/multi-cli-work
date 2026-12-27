package com.rafaam11.multicliwork.mobile.ui.read

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.answerKey
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.notify.isWaiting
import com.rafaam11.multicliwork.mobile.remote.Board
import com.rafaam11.multicliwork.mobile.remote.CONVERSATION_CAPABILITY
import com.rafaam11.multicliwork.mobile.remote.ConversationView
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.Requests
import com.rafaam11.multicliwork.mobile.remote.RunningTool
import com.rafaam11.multicliwork.mobile.remote.TalkItem
import com.rafaam11.multicliwork.mobile.remote.Turn
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.Divider
import com.rafaam11.multicliwork.mobile.ui.Placeholder
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.StatusDot
import com.rafaam11.multicliwork.mobile.ui.cards.ChoiceDraft
import com.rafaam11.multicliwork.mobile.ui.cards.ago
import com.rafaam11.multicliwork.mobile.ui.epochMs
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.turn.AnswerArea
import com.rafaam11.multicliwork.mobile.ui.turn.CardButton
import com.rafaam11.multicliwork.mobile.ui.turn.Code
import com.rafaam11.multicliwork.mobile.ui.turn.QuestionBody
import com.rafaam11.multicliwork.mobile.ui.turn.waitLabel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

private val STATUS_WORDS = mapOf(
    "working" to "작업 중", "starting" to "시작 중", "awaiting-input" to "입력 대기",
    "idle" to "대기", "exited" to "끝남", "error" to "오류",
)

/** What the screen lists, oldest first. */
sealed interface TalkRow {
    val key: String

    data class Entry(override val key: String, val item: TalkItem) : TalkRow
    data class Note(override val key: String, val text: String) : TalkRow
    /** What the session waits for, with its options. */
    data object Asking : TalkRow { override val key = "asking" }
    data class Running(val tool: RunningTool?) : TalkRow { override val key = "running" }
}

/**
 * The talk to show. Until the PC sends the conversation — or for good, when it cannot (an older PC, an agent whose
 * transcript it does not read) — the last prompt and reply stand in, as [turn] or the list's preview has them.
 */
fun talkRows(session: SessionSummary, view: ConversationView?, turn: Turn?): List<TalkRow> = buildList {
    val conversation = view?.conversation
    if (conversation != null) {
        if (conversation.more) add(TalkRow.Note("more", "이보다 앞의 대화는 터미널에서 봅니다"))
        val seen = mutableMapOf<String, Int>()
        // A resumed session can repeat an id, and the list crashes on a repeated key.
        for (item in conversation.items) {
            val times = seen.merge(item.id, 1, Int::plus)!!
            add(TalkRow.Entry(if (times == 1) "talk/${item.id}" else "talk/${item.id}/$times", item))
        }
    } else {
        (turn?.prompt?.text ?: session.turn?.prompt)?.let { add(TalkRow.Entry("prompt", TalkItem.Said("prompt", true, it, turn?.prompt?.truncated == true))) }
        (turn?.reply?.text ?: session.turn?.reply)?.let { add(TalkRow.Entry("reply", TalkItem.Said("reply", false, it, turn?.reply?.truncated == true))) }
    }
    if (session.status == "awaiting-approval" && session.pending != null) add(TalkRow.Asking)
    else if (session.status == "working") add(TalkRow.Running(conversation?.running))
    if (isEmpty()) add(TalkRow.Note("empty", "아직 대화가 없습니다"))
}

/**
 * A session read in the phone's own type: the recent talk with tool calls folded, what it is doing now or waits for,
 * and the answer buttons fixed at the bottom. It opens at the newest line and follows new ones, unless the reader
 * has scrolled up.
 */
@Composable
fun ReadScreen(
    board: Board,
    hostId: String,
    sessionId: String,
    requests: Requests,
    conversation: ConversationView?,
    nowMs: Long,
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
    val needsTurn = CONVERSATION_CAPABILITY !in host.capabilities || (conversation?.received == true && conversation.conversation == null)
    LaunchedEffect(hostId, sessionId, session.turn?.promptAt, session.turn?.replyAt, host.link, needsTurn) {
        if (needsTurn && host.link == HostLink.State.OPEN && "turns-v1" in host.capabilities) requests.turn(hostId, sessionId)?.let { turn = it }
    }
    val item = WaitingItem(host, session, 0)
    val answer = answers[answerKey(hostId, sessionId, session.attention?.generation)]
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            session.label,
            subtitle = listOfNotNull(if (session.status == "awaiting-approval") waitLabel(session) else STATUS_WORDS[session.status] ?: session.status, session.projectName, host.name).joinToString(" · "),
            stacked = true,
            onBack = if (wide) null else onBack,
        )
        val rows = remember(session, conversation, turn) { talkRows(session, conversation, turn) }
        Talk(rows, "$hostId/$sessionId", Modifier.weight(1f)) { row ->
            when (row) {
                is TalkRow.Note -> Text(row.text, style = Mcw.type.caption, color = Mcw.colors.quiet, modifier = Modifier.fillMaxWidth())
                is TalkRow.Entry -> when (val entry = row.item) {
                    is TalkItem.Said -> if (entry.mine) Mine(entry) else Reply(entry)
                    is TalkItem.Tools -> ToolsRow(entry)
                }
                is TalkRow.Running -> RunningRow(row.tool, nowMs)
                TalkRow.Asking -> Asking(item, answer, choiceDrafts, onChoiceDraft)
            }
        }
        Divider(vertical = false)
        if (isWaiting(session.status)) {
            AnswerArea(item, answer, choiceDrafts, { onSend(item, it) }, onTerminal)
        } else {
            CardButton("터미널", modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp), onClick = onTerminal)
        }
    }
}

/** The list is laid out from the bottom, so it opens at the newest row and a growing one pushes upward. */
@Composable
private fun Talk(rows: List<TalkRow>, session: String, modifier: Modifier, content: @Composable (TalkRow) -> Unit) {
    val state = remember(session) { LazyListState() }
    var following by remember(session) { mutableStateOf(true) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(state) {
        snapshotFlow { state.isScrollInProgress }.collect { scrolling -> if (!scrolling) following = !state.canScrollBackward }
    }
    LaunchedEffect(state, rows) { if (following) state.scrollToItem(0) }
    Box(modifier) {
        LazyColumn(
            Modifier.fillMaxSize(), state = state, reverseLayout = true, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.Top),
        ) { items(rows.asReversed(), key = { it.key }) { content(it) } }
        if (!following) Text(
            "↓ 최신", style = Mcw.type.secondaryStrong, color = Mcw.colors.onAccent,
            modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp).background(Mcw.colors.accent, RoundedCornerShape(16.dp))
                .clickable(role = Role.Button) { scope.launch { state.scrollToItem(0); following = true } }.padding(horizontal = 14.dp, vertical = 8.dp),
        )
    }
}

private const val MINE_LINES = 8

/** What the person sent, as typed. A long paste is folded: they know what it says. */
@Composable
private fun Mine(said: TalkItem.Said) {
    var open by rememberSaveable { mutableStateOf(false) }
    var long by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().background(Mcw.colors.raised, RoundedCornerShape(8.dp)).border(1.dp, Mcw.colors.line, RoundedCornerShape(8.dp))
            .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text("나", style = Mcw.type.captionStrong, color = Mcw.colors.accent)
        SelectionContainer {
            Text(said.text, style = Mcw.type.read, color = Mcw.colors.text, maxLines = if (open) Int.MAX_VALUE else MINE_LINES,
                overflow = TextOverflow.Ellipsis, onTextLayout = { if (!open) long = it.hasVisualOverflow })
        }
        if (long) Text(if (open) "접기" else "모두 보기", style = Mcw.type.secondaryStrong, color = Mcw.colors.muted,
            modifier = Modifier.clickable(role = Role.Button) { open = !open }.padding(vertical = 6.dp))
        if (said.truncated) Cut()
    }
}

@Composable
private fun Reply(said: TalkItem.Said) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SelectionContainer { Markdown(said.text) }
        if (said.truncated) Cut()
    }
}

@Composable
private fun Cut() = Text("내용이 길어 잘렸습니다 — 터미널에서 확인하세요", style = Mcw.type.caption, color = Mcw.colors.quiet)

@Composable
private fun ToolsRow(item: TalkItem.Tools) {
    var open by rememberSaveable { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Text("${if (open) "▾" else "▸"} 도구 ${item.count}번", style = Mcw.type.secondary, color = Mcw.colors.quiet,
            modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = if (open) "접기" else "펼치기") { open = !open }.padding(vertical = 5.dp))
        if (open) {
            if (item.count > item.tools.size) Text("앞의 ${item.count - item.tools.size}번은 줄였습니다", style = Mcw.type.caption, color = Mcw.colors.quiet)
            for (tool in item.tools) Row(Modifier.padding(start = 12.dp, top = 2.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(tool.name, style = Mcw.type.secondaryStrong, color = Mcw.colors.muted)
                Text(tool.target ?: "", style = Mcw.type.mono, color = Mcw.colors.quiet, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun RunningRow(tool: RunningTool?, nowMs: Long) {
    val minutes = epochMs(tool?.at)?.takeIf { nowMs - it >= 60_000 }?.let { ago(it, nowMs) }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        StatusDot(Mcw.colors.teal)
        Text(if (tool == null) "작업 중…" else "지금: ${tool.target ?: tool.name}", style = Mcw.type.secondaryStrong, color = Mcw.colors.teal,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        if (minutes != null) Text("${minutes}째", style = Mcw.type.caption, color = Mcw.colors.quiet)
    }
}

@Composable
private fun Asking(item: WaitingItem, answer: AnswerState?, choiceDrafts: Map<String, ChoiceDraft>, onChoiceDraft: (String, ChoiceDraft) -> Unit) {
    val pending = item.session.pending ?: return
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                when (pending.kind) { PendingKind.QUESTION -> "질문"; PendingKind.PLAN -> "계획"; PendingKind.PERMISSION -> "승인 요청" },
                style = Mcw.type.captionStrong, color = Mcw.colors.amber,
            )
            Divider(vertical = false)
        }
        when (pending.kind) {
            PendingKind.PERMISSION -> pending.summary?.let { Code(pending.tool, it) }
            PendingKind.QUESTION -> QuestionBody(item, answer, choiceDrafts, onChoiceDraft)
            PendingKind.PLAN -> SelectionContainer { Markdown(pending.plan ?: "") }
        }
        if (pending.truncated) Cut()
    }
}
