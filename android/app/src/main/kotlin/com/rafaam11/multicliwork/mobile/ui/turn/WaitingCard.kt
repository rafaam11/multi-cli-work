package com.rafaam11.multicliwork.mobile.ui.turn

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.choiceDraftKey
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.StatusDot
import com.rafaam11.multicliwork.mobile.ui.Tag
import com.rafaam11.multicliwork.mobile.ui.cards.Answers
import com.rafaam11.multicliwork.mobile.ui.cards.CardActions
import com.rafaam11.multicliwork.mobile.ui.cards.ChoiceDraft
import com.rafaam11.multicliwork.mobile.ui.cards.ago
import com.rafaam11.multicliwork.mobile.ui.cards.cardActions
import com.rafaam11.multicliwork.mobile.ui.cards.resultText
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwIcons
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize
import com.rafaam11.multicliwork.mobile.ui.theme.statusColor
import kotlinx.serialization.json.JsonObject

/** The word a card leads with: what the session waits for. */
fun waitLabel(session: SessionSummary): String = when {
    session.status == "awaiting-input" -> "입력"
    session.pending?.kind == PendingKind.QUESTION -> "질문"
    session.pending?.kind == PendingKind.PLAN -> "계획"
    else -> "승인"
}

/**
 * One waiting session on 내 차례. Its buttons follow [cardActions]; anything a card cannot answer opens the
 * terminal. A sent answer shows its result in place of the buttons. Tapping the card's head opens the reading screen.
 */
@Composable
fun WaitingCard(
    item: WaitingItem,
    nowMs: Long,
    answer: AnswerState?,
    choiceDrafts: Map<String, ChoiceDraft> = emptyMap(),
    onChoiceDraft: (String, ChoiceDraft) -> Unit = { _, _ -> },
    onSend: (JsonObject) -> Unit,
    onOpen: () -> Unit,
    onTerminal: () -> Unit,
) {
    val session = item.session
    val actions = cardActions(session, item.host.capabilities)
    val accent = statusColor(session.status)
    Column(
        Modifier.fillMaxWidth().background(Mcw.colors.surface, RoundedCornerShape(McwSize.cardRadius))
            .border(1.dp, Mcw.colors.line, RoundedCornerShape(McwSize.cardRadius)),
    ) {
        Row(
            Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = "자세히", onClick = onOpen).padding(start = 12.dp, end = 12.dp, top = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            StatusDot(accent)
            Text(waitLabel(session), style = Mcw.type.secondaryStrong, color = accent)
            Text(session.projectName ?: session.label, style = Mcw.type.uiStrong, color = Mcw.colors.text, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            Tag(item.host.name)
            Text(ago(item.sinceMs.coerceAtMost(nowMs), nowMs), style = Mcw.type.caption, color = Mcw.colors.quiet)
        }
        Body(session, actions)
        AnswerArea(item, answer, choiceDrafts, onChoiceDraft, onSend, onTerminal)
    }
}

/** A waiting session's buttons, or the result of the answer sent. The card and the reading screen share it. */
@Composable
fun AnswerArea(
    item: WaitingItem,
    answer: AnswerState?,
    choiceDrafts: Map<String, ChoiceDraft> = emptyMap(),
    onChoiceDraft: (String, ChoiceDraft) -> Unit = { _, _ -> },
    onSend: (JsonObject) -> Unit,
    onTerminal: () -> Unit,
) {
    val actions = cardActions(item.session, item.host.capabilities)
    val online = item.host.link == HostLink.State.OPEN
    when {
        answer?.sending == true -> Note("보내는 중…", Mcw.colors.muted)
        answer?.result != null && answer.result == AnswerResult.Sent -> Note("✓ ${resultText(answer.result)}", Mcw.colors.green)
        else -> {
            if (answer?.result != null) Note(resultText(answer.result), Mcw.colors.amber)
            if (!online) Note("PC 연결 안 됨 — 다시 연결되면 답할 수 있습니다", Mcw.colors.quiet)
            Buttons(item.host.hostId, item.session, actions, enabled = online, choiceDrafts = choiceDrafts, onChoiceDraft = onChoiceDraft, onSend = onSend, onTerminal = onTerminal)
        }
    }
}

@Composable
private fun Body(session: SessionSummary, actions: CardActions) {
    val pending = session.pending
    when {
        actions is CardActions.Choose -> Column(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            for (question in actions.questions.take(1)) Text(question.question, style = Mcw.type.ui, color = Mcw.colors.text, maxLines = 3, overflow = TextOverflow.Ellipsis)
            if (actions.questions.size > 1) Text("질문 ${actions.questions.size}개", style = Mcw.type.caption, color = Mcw.colors.quiet)
        }
        actions is CardActions.Plan -> Text(actions.plan.lines().filter { it.isNotBlank() }.take(6).joinToString("\n"), style = Mcw.type.secondary,
            color = Mcw.colors.muted, maxLines = 6, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
        pending?.summary != null -> Code(pending.tool, pending.summary)
        session.turn?.reply != null -> Text(session.turn.reply, style = Mcw.type.ui, color = Mcw.colors.muted, maxLines = 3,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
        else -> Box(Modifier.height(6.dp))
    }
}

@Composable
fun Code(tool: String?, summary: String) {
    val amber = Mcw.colors.amber
    Box(
        Modifier.padding(horizontal = 12.dp, vertical = 6.dp).fillMaxWidth().background(Mcw.colors.bg, RoundedCornerShape(6.dp))
            .border(1.dp, Mcw.colors.line, RoundedCornerShape(6.dp)).padding(horizontal = 9.dp, vertical = 7.dp),
    ) {
        Text(
            buildAnnotatedString {
                if (tool != null) withStyle(SpanStyle(color = amber, fontWeight = FontWeight.SemiBold)) { append("$tool ") }
                append(summary)
            },
            style = Mcw.type.mono, color = Mcw.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun Note(text: String, color: Color) {
    Text(text, style = Mcw.type.secondaryStrong, color = color, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
}

@Composable
private fun Buttons(
    hostId: String,
    session: SessionSummary,
    actions: CardActions,
    enabled: Boolean,
    choiceDrafts: Map<String, ChoiceDraft>,
    onChoiceDraft: (String, ChoiceDraft) -> Unit,
    onSend: (JsonObject) -> Unit,
    onTerminal: () -> Unit,
) {
    when (actions) {
        is CardActions.Permission -> ButtonRow {
            CardButton("허용", primary = true, enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.permission(session, actions.pendingId, approve = true)) }
            CardButton("거절", enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.permission(session, actions.pendingId, approve = false)) }
            TerminalButton(onTerminal)
        }
        is CardActions.Choose -> ChoosePanel(hostId, session, actions, enabled, choiceDrafts, onChoiceDraft, onSend, onTerminal)
        is CardActions.Plan -> PlanPanel(session, actions, enabled, onSend, onTerminal)
        CardActions.Reply -> ReplyRow(enabled, onTerminal) { onSend(Answers.reply(session, it)) }
        CardActions.TerminalOnly -> ButtonRow {
            Text("터미널에서 답하세요", style = Mcw.type.secondary, color = Mcw.colors.quiet, modifier = Modifier.weight(1f).padding(start = 4.dp))
            CardButton("터미널", onClick = onTerminal)
        }
    }
}

/** Options are picked first and sent with 보내기: a mistaken tap must not answer the dialog. */
@Composable
private fun ChoosePanel(
    hostId: String,
    session: SessionSummary,
    actions: CardActions.Choose,
    enabled: Boolean,
    choiceDrafts: Map<String, ChoiceDraft>,
    onChoiceDraft: (String, ChoiceDraft) -> Unit,
    onSend: (JsonObject) -> Unit,
    onTerminal: () -> Unit,
) {
    val draftKey = choiceDraftKey(hostId, session.id, actions.pendingId)
    val saved = choiceDrafts[draftKey]?.takeIf { it.questions == actions.questions }
    var localDraft by remember(draftKey) { mutableStateOf(saved ?: ChoiceDraft.start(actions.questions)) }
    val draft = saved ?: localDraft
    val updateDraft: (ChoiceDraft) -> Unit = { next ->
        localDraft = next
        onChoiceDraft(draftKey, next)
    }
    Column(Modifier.padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        actions.questions.forEachIndexed { index, question ->
            if (actions.questions.size > 1) Text("${index + 1}. ${question.question}", style = Mcw.type.secondaryStrong, color = Mcw.colors.text)
            QuestionOptions(question, draft, index, enabled, updateDraft)
        }
    }
    ButtonRow {
        CardButton("보내기", primary = true, enabled = enabled && draft.complete, modifier = Modifier.weight(1f)) {
            onSend(Answers.choose(session, actions.pendingId, draft.choices()))
        }
        TerminalButton(onTerminal)
    }
}

@Composable
private fun QuestionOptions(question: Question, draft: ChoiceDraft, index: Int, enabled: Boolean, onChange: (ChoiceDraft) -> Unit) {
    question.options.forEachIndexed { optionIndex, option ->
        val number = optionIndex + 1
        val picked = number in draft.picks(index)
        Row(
            Modifier.fillMaxWidth().height(40.dp)
                .background(if (picked) Mcw.colors.hover else Color.Transparent, RoundedCornerShape(McwSize.buttonRadius))
                .border(1.dp, if (picked) Mcw.colors.accent else Mcw.colors.line, RoundedCornerShape(McwSize.buttonRadius))
                .clickable(enabled = enabled, role = if (question.multiSelect) Role.Checkbox else Role.RadioButton) { onChange(draft.toggle(index, number)) }
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(if (question.multiSelect) (if (picked) "☑" else "☐") else "$number", style = Mcw.type.secondaryStrong, color = Mcw.colors.muted)
            Text(option.label, style = Mcw.type.ui, color = Mcw.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (option.description.isNotBlank()) {
                Text(option.description, style = Mcw.type.caption, color = Mcw.colors.quiet, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            }
        }
    }
    if (!question.multiSelect) {
        LineField(draft.text(index) ?: "", placeholder = "직접 입력…", enabled = enabled, modifier = Modifier.fillMaxWidth()) { onChange(draft.setText(index, it)) }
    }
}

@Composable
private fun PlanPanel(session: SessionSummary, actions: CardActions.Plan, enabled: Boolean, onSend: (JsonObject) -> Unit, onTerminal: () -> Unit) {
    var changing by rememberSaveable(actions.pendingId) { mutableStateOf(false) }
    var text by rememberSaveable(actions.pendingId) { mutableStateOf("") }
    if (!changing) {
        ButtonRow {
            CardButton("승인하고 진행", primary = true, enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.plan(session, actions.pendingId, 1, null)) }
            CardButton("편집은 확인하며", enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.plan(session, actions.pendingId, 2, null)) }
        }
        ButtonRow {
            CardButton("고칠 점 말하기…", enabled = enabled, modifier = Modifier.weight(1f)) { changing = true }
            TerminalButton(onTerminal)
        }
    } else {
        ButtonRow {
            LineField(text, placeholder = "고칠 점", enabled = enabled, modifier = Modifier.weight(1f)) { text = it }
            CardButton("보내기", primary = true, enabled = enabled && text.isNotBlank()) {
                onSend(Answers.plan(session, actions.pendingId, 3, text.replace(Regex("[\\r\\n]+"), " ").trim()))
            }
        }
    }
}

@Composable
private fun ReplyRow(enabled: Boolean, onTerminal: () -> Unit, onSend: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    ButtonRow {
        LineField(text, placeholder = "답 쓰기…", enabled = enabled, modifier = Modifier.weight(1f), onDone = { if (text.isNotBlank()) onSend(text.trim()) }) { text = it }
        Box(
            Modifier.size(McwSize.button).background(if (enabled && text.isNotBlank()) Mcw.colors.accent else Mcw.colors.raised, RoundedCornerShape(McwSize.buttonRadius))
                .clickable(enabled = enabled && text.isNotBlank(), role = Role.Button, onClickLabel = "보내기") { onSend(text.trim()) },
            contentAlignment = Alignment.Center,
        ) { Icon(McwIcons.Send, contentDescription = "보내기", tint = if (enabled && text.isNotBlank()) Mcw.colors.onAccent else Mcw.colors.quiet, modifier = Modifier.size(18.dp)) }
        TerminalButton(onTerminal)
    }
}

@Composable
private fun ButtonRow(content: @Composable RowScope.() -> Unit) {
    Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = content)
}

@Composable
fun CardButton(label: String, primary: Boolean = false, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val background = when {
        !enabled -> Mcw.colors.raised
        primary -> Mcw.colors.accent
        else -> Mcw.colors.raised
    }
    val content = when {
        !enabled -> Mcw.colors.quiet
        primary -> Mcw.colors.onAccent
        else -> Mcw.colors.text
    }
    Box(
        modifier.height(McwSize.button).background(background, RoundedCornerShape(McwSize.buttonRadius))
            .border(1.dp, if (primary && enabled) Mcw.colors.accent else Mcw.colors.lineStrong, RoundedCornerShape(McwSize.buttonRadius))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) { Text(label, style = Mcw.type.uiStrong, color = content, maxLines = 1) }
}

@Composable
fun TerminalButton(onClick: () -> Unit) {
    Box(Modifier.size(McwSize.button).clickable(role = Role.Button, onClickLabel = "터미널", onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(McwIcons.Terminal, contentDescription = "터미널", tint = Mcw.colors.muted, modifier = Modifier.size(20.dp))
    }
}

/** One line of text, as the PC's dialog fields take it. */
@Composable
fun LineField(value: String, placeholder: String, enabled: Boolean, modifier: Modifier = Modifier, onDone: (() -> Unit)? = null, onChange: (String) -> Unit) {
    BasicTextField(
        value = value,
        onValueChange = { onChange(it.replace(Regex("[\\r\\n]+"), " ")) },
        enabled = enabled,
        singleLine = true,
        textStyle = Mcw.type.ui.copy(color = Mcw.colors.text),
        cursorBrush = SolidColor(Mcw.colors.accent),
        keyboardOptions = KeyboardOptions(imeAction = if (onDone != null) ImeAction.Send else ImeAction.Done),
        keyboardActions = KeyboardActions(onSend = { onDone?.invoke() }),
        modifier = modifier.height(McwSize.button).background(Mcw.colors.bg, RoundedCornerShape(McwSize.buttonRadius))
            .border(1.dp, Mcw.colors.lineStrong, RoundedCornerShape(McwSize.buttonRadius)),
        decorationBox = { inner ->
            Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.CenterStart) {
                if (value.isEmpty()) Text(placeholder, style = Mcw.type.ui, color = Mcw.colors.quiet)
                inner()
            }
        },
    )
}

/** A recently answered session that no longer waits, so the result stays in sight a while. */
@Composable
fun AnsweredRow(state: AnswerState) {
    Row(
        Modifier.fillMaxWidth().background(Mcw.colors.surface, RoundedCornerShape(McwSize.cardRadius))
            .border(1.dp, Mcw.colors.line, RoundedCornerShape(McwSize.cardRadius)).padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(state.title, style = Mcw.type.uiStrong, color = Mcw.colors.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
        Tag(state.hostName)
        Box(Modifier.width(4.dp))
        Text(state.result?.let(::resultText) ?: "", style = Mcw.type.secondaryStrong,
            color = if (state.result == AnswerResult.Sent) Mcw.colors.green else Mcw.colors.amber, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
