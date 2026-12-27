package com.rafaam11.multicliwork.mobile.ui.turn

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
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
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.AnswerState
import com.rafaam11.multicliwork.mobile.choiceDraftKey
import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import com.rafaam11.multicliwork.mobile.remote.AnswerResult
import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.WaitingItem
import com.rafaam11.multicliwork.mobile.ui.cards.Answers
import com.rafaam11.multicliwork.mobile.ui.cards.CardActions
import com.rafaam11.multicliwork.mobile.ui.cards.ChoiceDraft
import com.rafaam11.multicliwork.mobile.ui.cards.cardActions
import com.rafaam11.multicliwork.mobile.ui.cards.resultText
import com.rafaam11.multicliwork.mobile.ui.read.Markdown
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwIcons
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize
import kotlinx.serialization.json.JsonObject

/**
 * A waiting session's buttons, or the result of the answer sent, fixed under the conversation. Its buttons follow
 * [cardActions]; anything the phone cannot answer opens the terminal. A question's options are in the conversation
 * itself ([QuestionBody]); only 보내기 is here.
 */
@Composable
fun AnswerArea(
    item: WaitingItem,
    answer: AnswerState?,
    choiceDrafts: Map<String, ChoiceDraft> = emptyMap(),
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
            Buttons(item.host.hostId, item.session, actions, enabled = online, choiceDrafts = choiceDrafts, onSend = onSend, onTerminal = onTerminal)
        }
    }
}

@Composable
fun Code(tool: String?, summary: String) {
    val amber = Mcw.colors.amber
    Box(
        Modifier.fillMaxWidth().background(Mcw.colors.sidebar, RoundedCornerShape(6.dp))
            .border(1.dp, Mcw.colors.line, RoundedCornerShape(6.dp)).padding(horizontal = 9.dp, vertical = 7.dp),
    ) {
        Text(
            buildAnnotatedString {
                if (tool != null) withStyle(SpanStyle(color = amber, fontWeight = FontWeight.SemiBold)) { append("$tool ") }
                append(summary)
            },
            style = Mcw.type.mono, color = Mcw.colors.text,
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
    onSend: (JsonObject) -> Unit,
    onTerminal: () -> Unit,
) {
    when (actions) {
        is CardActions.Permission -> ButtonRow {
            CardButton("허용", primary = true, enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.permission(session, actions.pendingId, approve = true)) }
            CardButton("거절", enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.permission(session, actions.pendingId, approve = false)) }
            TerminalButton(onTerminal)
        }
        // Options are picked first and sent with 보내기: a mistaken tap must not answer the dialog.
        is CardActions.Choose -> {
            val draft = choiceDraft(hostId, session, actions, choiceDrafts)
            ButtonRow {
                CardButton("보내기", primary = true, enabled = enabled && draft.complete, modifier = Modifier.weight(1f)) {
                    onSend(Answers.choose(session, actions.pendingId, draft.choices()))
                }
                TerminalButton(onTerminal)
            }
        }
        is CardActions.Plan -> PlanPanel(session, actions, enabled, onSend, onTerminal)
        CardActions.Reply -> ReplyRow(enabled, onTerminal) { onSend(Answers.reply(session, it)) }
        CardActions.TerminalOnly -> ButtonRow {
            Text("터미널에서 답하세요", style = Mcw.type.secondary, color = Mcw.colors.quiet, modifier = Modifier.weight(1f).padding(start = 4.dp))
            CardButton("터미널", onClick = onTerminal)
        }
    }
}

private fun choiceDraft(hostId: String, session: SessionSummary, actions: CardActions.Choose, drafts: Map<String, ChoiceDraft>): ChoiceDraft =
    drafts[choiceDraftKey(hostId, session.id, actions.pendingId)]?.takeIf { it.questions == actions.questions } ?: ChoiceDraft.start(actions.questions)

/** The questions in full with their options to pick. Where the phone cannot answer, they are only to read. */
@Composable
fun QuestionBody(item: WaitingItem, answer: AnswerState?, choiceDrafts: Map<String, ChoiceDraft>, onChoiceDraft: (String, ChoiceDraft) -> Unit) {
    val session = item.session
    val actions = cardActions(session, item.host.capabilities) as? CardActions.Choose
    val questions = session.pending?.questions ?: return
    val draft = actions?.let { choiceDraft(item.host.hostId, session, it, choiceDrafts) } ?: ChoiceDraft.start(questions)
    val enabled = actions != null && item.host.link == HostLink.State.OPEN && answer?.sending != true && answer?.result != AnswerResult.Sent
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        questions.forEachIndexed { index, question ->
            Markdown(if (questions.size > 1) "**${index + 1}/${questions.size}** ${question.question}" else question.question, Modifier.padding(top = if (index > 0) 8.dp else 0.dp))
            if (question.multiSelect) Text("여러 개를 고를 수 있습니다", style = Mcw.type.caption, color = Mcw.colors.quiet)
            QuestionOptions(question, draft, index, enabled, answerable = actions != null) { next ->
                if (actions != null) onChoiceDraft(choiceDraftKey(item.host.hostId, session.id, actions.pendingId), next)
            }
        }
    }
}

@Composable
private fun QuestionOptions(question: Question, draft: ChoiceDraft, index: Int, enabled: Boolean, answerable: Boolean, onChange: (ChoiceDraft) -> Unit) {
    question.options.forEachIndexed { optionIndex, option ->
        val number = optionIndex + 1
        val picked = number in draft.picks(index)
        Row(
            Modifier.fillMaxWidth().heightIn(min = 40.dp)
                .background(if (picked) Mcw.colors.hover else Color.Transparent, RoundedCornerShape(McwSize.buttonRadius))
                .border(1.dp, if (picked) Mcw.colors.accent else Mcw.colors.line, RoundedCornerShape(McwSize.buttonRadius))
                .selectable(picked, enabled = enabled, role = if (question.multiSelect) Role.Checkbox else Role.RadioButton) { onChange(draft.toggle(index, number)) }
                .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(9.dp),
        ) {
            Text(if (question.multiSelect) (if (picked) "☑" else "☐") else (if (picked) "●" else "○"), style = Mcw.type.uiStrong,
                color = if (picked) Mcw.colors.accent else Mcw.colors.muted)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(option.label, style = Mcw.type.uiStrong, color = Mcw.colors.text)
                if (option.description.isNotBlank()) Text(option.description, style = Mcw.type.ui, color = Mcw.colors.muted)
            }
        }
    }
    if (answerable && !question.multiSelect) {
        LineField(draft.text(index) ?: "", placeholder = "직접 입력…", enabled = enabled, modifier = Modifier.fillMaxWidth()) { onChange(draft.setText(index, it)) }
    }
}

@Composable
private fun PlanPanel(session: SessionSummary, actions: CardActions.Plan, enabled: Boolean, onSend: (JsonObject) -> Unit, onTerminal: () -> Unit) {
    var changing by rememberSaveable(actions.pendingId) { mutableStateOf(false) }
    var text by rememberSaveable(actions.pendingId) { mutableStateOf("") }
    if (!changing) {
        val approve: @Composable RowScope.() -> Unit = {
            CardButton("승인하고 진행", primary = true, enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.plan(session, actions.pendingId, 1, null)) }
            CardButton("편집은 확인하며", enabled = enabled, modifier = Modifier.weight(1f)) { onSend(Answers.plan(session, actions.pendingId, 2, null)) }
        }
        val other: @Composable RowScope.() -> Unit = {
            CardButton("고칠 점…", enabled = enabled, modifier = Modifier.weight(0.8f)) { changing = true }
            TerminalButton(onTerminal)
        }
        // One row where it fits: the closed fold is short, and the plan needs the height.
        BoxWithConstraints {
            if (maxWidth >= 420.dp) ButtonRow { approve(); other() }
            else Column { ButtonRow { approve() }; ButtonRow { other() } }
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
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 7.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically, content = content)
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
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 10.dp),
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
