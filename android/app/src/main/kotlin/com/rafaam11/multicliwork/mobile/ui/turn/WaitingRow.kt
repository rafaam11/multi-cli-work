package com.rafaam11.multicliwork.mobile.ui.turn

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.Divider
import com.rafaam11.multicliwork.mobile.ui.StatusDot
import com.rafaam11.multicliwork.mobile.ui.Tag
import com.rafaam11.multicliwork.mobile.ui.cards.ago
import com.rafaam11.multicliwork.mobile.ui.cards.resultText
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.statusColor

/** The word a row leads with: what the session waits for. */
fun waitLabel(session: SessionSummary): String = when {
    session.status == "awaiting-input" -> "입력"
    session.pending?.kind == PendingKind.QUESTION -> "질문"
    session.pending?.kind == PendingKind.PLAN -> "계획"
    else -> "승인"
}

/** A row's second line: the project, then the start of what it asks — or of its last reply. */
fun waitPreview(session: SessionSummary): String {
    val pending = session.pending.takeIf { session.status == "awaiting-approval" }
    val asked = when (pending?.kind) {
        PendingKind.QUESTION -> pending.questions.firstOrNull()?.question
        PendingKind.PLAN -> pending.plan
        PendingKind.PERMISSION -> listOfNotNull(pending.tool, pending.summary).joinToString(" ")
        null -> null
    }
    val text = asked?.takeIf(String::isNotBlank) ?: session.turn?.reply ?: session.turn?.prompt ?: ""
    // Marks that only mean something once drawn are noise on one line.
    val line = text.replace(Regex("(?m)^\\s*(#{1,6}|[-*+>])\\s+"), "").replace(Regex("\\*\\*|`"), "").replace(Regex("\\s+"), " ").trim()
    return listOfNotNull(session.projectName, line.ifEmpty { null }).joinToString(" · ")
}

/** One waiting session on 내 차례, in two lines. Tapping it opens the conversation, where it is answered. */
@Composable
fun WaitingRow(item: WaitingItem, nowMs: Long, answer: AnswerState?, selected: Boolean, onOpen: () -> Unit) {
    val session = item.session
    val accent = statusColor(session.status)
    Column(
        Modifier.fillMaxWidth().background(if (selected) Mcw.colors.hover else Color.Transparent)
            .clickable(role = Role.Button, onClickLabel = "대화 열기", onClick = onOpen).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            StatusDot(accent)
            Text(waitLabel(session), style = Mcw.type.secondaryStrong, color = accent)
            Text(session.label, style = Mcw.type.uiStrong, color = Mcw.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Tag(item.host.name)
            Text(ago(item.sinceMs.coerceAtMost(nowMs), nowMs), style = Mcw.type.caption, color = Mcw.colors.quiet)
        }
        val result = answer?.result
        Text(
            when {
                answer?.sending == true -> "보내는 중…"
                result != null -> resultText(result)
                else -> waitPreview(session)
            },
            style = Mcw.type.secondary,
            color = when (result) { null -> Mcw.colors.muted; AnswerResult.Sent -> Mcw.colors.green; else -> Mcw.colors.amber },
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 15.dp),
        )
    }
    Divider(vertical = false)
}

/** A recently answered session that no longer waits, so the result stays in sight a while. */
@Composable
fun AnsweredRow(state: AnswerState) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(state.title, style = Mcw.type.ui, color = Mcw.colors.muted, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Tag(state.hostName)
        Text(state.result?.let(::resultText) ?: "", style = Mcw.type.secondaryStrong,
            color = if (state.result == AnswerResult.Sent) Mcw.colors.green else Mcw.colors.amber, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    Divider(vertical = false)
}
