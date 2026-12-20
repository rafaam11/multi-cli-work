package com.rafaam11.multicliwork.mobile.ui.assistants

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.assistants.AssistantComposeState
import com.rafaam11.multicliwork.mobile.assistants.AssistantId
import com.rafaam11.multicliwork.mobile.assistants.AssistantMail
import com.rafaam11.multicliwork.mobile.assistants.AssistantMailSection
import com.rafaam11.multicliwork.mobile.assistants.AssistantMailStatus
import com.rafaam11.multicliwork.mobile.assistants.ComposeDraft
import com.rafaam11.multicliwork.mobile.assistants.ME
import com.rafaam11.multicliwork.mobile.assistants.MESSAGE_LIMIT
import com.rafaam11.multicliwork.mobile.assistants.NEW_ROOM
import com.rafaam11.multicliwork.mobile.assistants.SHARED_COMPOSE_NOTE
import com.rafaam11.multicliwork.mobile.assistants.TITLE_LIMIT
import com.rafaam11.multicliwork.mobile.assistants.WAKE_POINTER
import com.rafaam11.multicliwork.mobile.assistants.canSendDraft
import com.rafaam11.multicliwork.mobile.assistants.cleanMessage
import com.rafaam11.multicliwork.mobile.assistants.cleanTitle
import com.rafaam11.multicliwork.mobile.assistants.replyDraft
import com.rafaam11.multicliwork.mobile.assistants.sendResultFailureText
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize
import com.rafaam11.multicliwork.mobile.ui.turn.CardButton

@Composable
fun assistantColor(id: AssistantId): Color = when (id) {
    AssistantId.DUET -> Color(0xFFD97757)
    AssistantId.DOTS -> Mcw.colors.green
    AssistantId.MUSE -> Mcw.colors.blue
    AssistantId.PICKLE -> Mcw.colors.violet
}

@Composable
fun AssistantBadge(person: String, sizeDp: Int = 20) {
    val assistant = AssistantId.fromId(person)
    val bg = if (assistant != null) assistantColor(assistant) else Mcw.colors.raised
    val fg = if (assistant != null) Color.White else Mcw.colors.muted
    val text = when (assistant) {
        AssistantId.DUET -> "D"
        AssistantId.DOTS -> "G"
        AssistantId.MUSE -> "M"
        AssistantId.PICKLE -> "P"
        null -> when (person) {
            "all" -> "ALL"
            ME -> "나"
            else -> person.take(1).uppercase()
        }
    }
    Box(
        Modifier
            .size(sizeDp.dp)
            .background(bg, RoundedCornerShape(5.dp)),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = Mcw.type.captionStrong, color = fg, maxLines = 1)
    }
}

@Composable
fun mailStatusColor(status: AssistantMailStatus, answered: Boolean = false): Color = when {
    answered -> Mcw.colors.teal
    status == AssistantMailStatus.BLOCKED -> Mcw.colors.red
    status == AssistantMailStatus.REVIEW -> Mcw.colors.amber
    status == AssistantMailStatus.IN_PROGRESS -> Mcw.colors.blue
    status == AssistantMailStatus.COMPLETED -> Mcw.colors.green
    else -> Mcw.colors.muted
}

@Composable
fun StatusPill(text: String, color: Color) {
    Box(
        Modifier
            .border(1.dp, color.copy(alpha = 0.5f), RoundedCornerShape(4.dp))
            .background(color.copy(alpha = 0.12f), RoundedCornerShape(4.dp))
            .padding(horizontal = 6.dp, vertical = 2.dp),
    ) {
        Text(text, style = Mcw.type.captionStrong, color = color)
    }
}

@Composable
fun StatusBanner(text: String, isError: Boolean = false) {
    val color = if (isError) Mcw.colors.red else Mcw.colors.amber
    Box(
        Modifier
            .fillMaxWidth()
            .background(color.copy(alpha = 0.12f), RoundedCornerShape(8.dp))
            .border(1.dp, color.copy(alpha = 0.35f), RoundedCornerShape(8.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
    ) {
        Text(text, style = Mcw.type.secondary, color = if (isError) Mcw.colors.red else Mcw.colors.text)
    }
}

@Composable
fun MailSectionsView(sections: List<AssistantMailSection>, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (section in sections) {
            if (section.heading.isBlank() && section.body.isBlank()) continue
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                if (section.heading.isNotBlank()) {
                    Text(section.heading, style = Mcw.type.secondaryStrong, color = Mcw.colors.muted)
                }
                if (section.body.isNotBlank()) {
                    Text(section.body.trim(), style = Mcw.type.read, color = Mcw.colors.text)
                }
            }
        }
    }
}

@Composable
fun WakeCopyRow(assistant: AssistantId, mail: AssistantMail, onCopy: (String) -> Unit) {
    var copied by remember(mail.file) { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                if (assistant.opensMailbox) "정해진 때 스스로 읽습니다" else "깨워야 읽습니다",
                style = Mcw.type.caption,
                color = Mcw.colors.quiet,
            )
            Text(
                "문구 복사",
                style = Mcw.type.secondaryStrong,
                color = Mcw.colors.accent,
                modifier = Modifier
                    .clickable(role = Role.Button) {
                        onCopy(replyDraft(mail, WAKE_POINTER))
                        copied = true
                    }
                    .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
        if (copied) {
            Text(
                "문구를 복사했습니다. 대화창에 붙여 넣어 보내면 됩니다.",
                style = Mcw.type.caption,
                color = Mcw.colors.teal,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ComposeMailForm(
    draftKey: String,
    compose: AssistantComposeState,
    writable: Boolean,
    status: String?,
    onEdit: ((ComposeDraft) -> ComposeDraft) -> Unit,
    onSend: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val inRoom = draftKey != NEW_ROOM
    val slot = compose.slot(draftKey)
    val draft = slot.draft
    val sending = compose.sending
    val notice = compose.noticeFor(draftKey)
    val titleLen = cleanTitle(draft.title).length
    val messageLen = cleanMessage(draft.message).length
    val canSubmit = !sending && writable && canSendDraft(draft)

    val fieldColors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Mcw.colors.text,
        unfocusedTextColor = Mcw.colors.text,
        disabledTextColor = Mcw.colors.muted,
        focusedBorderColor = Mcw.colors.accent,
        unfocusedBorderColor = Mcw.colors.line,
        focusedContainerColor = Mcw.colors.surface,
        unfocusedContainerColor = Mcw.colors.surface,
        cursorColor = Mcw.colors.accent,
    )

    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("받는 비서", style = Mcw.type.secondaryStrong, color = Mcw.colors.muted)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            for (assistant in AssistantId.COMPOSE_ORDER) {
                val selected = assistant in draft.to
                val color = assistantColor(assistant)
                Row(
                    Modifier
                        .border(
                            1.dp,
                            if (selected) color else Mcw.colors.line,
                            RoundedCornerShape(8.dp),
                        )
                        .background(
                            if (selected) color.copy(alpha = 0.16f) else Mcw.colors.surface,
                            RoundedCornerShape(8.dp),
                        )
                        .clickable(enabled = !sending, role = Role.Checkbox) {
                            onEdit { d ->
                                val next = if (assistant in d.to) d.to - assistant else d.to + assistant
                                d.copy(to = AssistantId.inOrder(next))
                            }
                        }
                        .padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    AssistantBadge(assistant.id, sizeDp = 16)
                    Text(
                        assistant.label,
                        style = Mcw.type.secondaryStrong,
                        color = if (selected) Mcw.colors.text else Mcw.colors.muted,
                    )
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("제목", style = Mcw.type.secondaryStrong, color = Mcw.colors.muted)
                Text(
                    "$titleLen / $TITLE_LIMIT",
                    style = Mcw.type.caption,
                    color = if (titleLen > TITLE_LIMIT) Mcw.colors.red else Mcw.colors.quiet,
                )
            }
            OutlinedTextField(
                value = draft.title,
                onValueChange = { value -> onEdit { it.copy(title = value) } },
                enabled = !sending,
                singleLine = true,
                placeholder = { Text("무슨 일인지 한 줄로", style = Mcw.type.ui, color = Mcw.colors.quiet) },
                textStyle = Mcw.type.ui,
                colors = fieldColors,
                modifier = Modifier.fillMaxWidth(),
            )
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                Text(if (inRoom) "이어 할 말" else "할 말", style = Mcw.type.secondaryStrong, color = Mcw.colors.muted)
                Text(
                    "$messageLen / $MESSAGE_LIMIT",
                    style = Mcw.type.caption,
                    color = if (messageLen > MESSAGE_LIMIT) Mcw.colors.red else Mcw.colors.quiet,
                )
            }
            OutlinedTextField(
                value = draft.message,
                onValueChange = { value -> onEdit { it.copy(message = value) } },
                enabled = !sending,
                minLines = if (inRoom) 3 else 5,
                maxLines = 10,
                placeholder = { Text("비서에게 맡길 내용이나 질문을 적으세요", style = Mcw.type.ui, color = Mcw.colors.quiet) },
                textStyle = Mcw.type.read,
                colors = fieldColors,
                modifier = Modifier.fillMaxWidth().heightIn(min = if (inRoom) 84.dp else 130.dp),
            )
        }

        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            CheckOption(
                label = "급함",
                checked = draft.urgent,
                enabled = !sending,
                onToggle = { checked -> onEdit { it.copy(urgent = checked) } },
            )
            if (inRoom) {
                CheckOption(
                    label = "공유 회의록",
                    checked = draft.shared,
                    enabled = !sending,
                    onToggle = { checked -> onEdit { it.copy(shared = checked) } },
                )
            }
        }

        if (inRoom && draft.shared) {
            Text(SHARED_COMPOSE_NOTE, style = Mcw.type.caption, color = Mcw.colors.amber)
        }

        if (status != null) {
            StatusBanner(status)
        }

        val retry = slot.retry
        if (retry != null) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(Mcw.colors.red.copy(alpha = 0.1f), RoundedCornerShape(8.dp))
                    .border(1.dp, Mcw.colors.red.copy(alpha = 0.35f), RoundedCornerShape(8.dp))
                    .padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (retry.done.isNotEmpty()) {
                    Text(
                        "들어감: ${retry.done.joinToString(", ") { it.label }}",
                        style = Mcw.type.caption,
                        color = Mcw.colors.green,
                    )
                }
                for (failed in retry.failed) {
                    Text(sendResultFailureText(failed), style = Mcw.type.secondary, color = Mcw.colors.red)
                }
            }
        }

        if (slot.error != null) {
            StatusBanner(slot.error, isError = true)
        }

        if (notice != null && notice != slot.error) {
            StatusBanner(notice)
        }

        val buttonText = when {
            compose.sendingKey == draftKey -> "우편 넣는 중…"
            slot.retry != null -> "실패한 비서에게 다시 넣기"
            else -> if (inRoom) "이어 말하기" else "우편 넣기"
        }
        CardButton(
            label = buttonText,
            primary = true,
            enabled = canSubmit,
            modifier = Modifier.fillMaxWidth(),
            onClick = onSend,
        )
        Spacer(Modifier.height(4.dp))
    }
}

@Composable
private fun CheckOption(label: String, checked: Boolean, enabled: Boolean, onToggle: (Boolean) -> Unit) {
    Row(
        Modifier.clickable(enabled = enabled, role = Role.Checkbox) { onToggle(!checked) },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(
            checked = checked,
            onCheckedChange = onToggle,
            enabled = enabled,
            colors = CheckboxDefaults.colors(
                checkedColor = Mcw.colors.accent,
                uncheckedColor = Mcw.colors.muted,
                checkmarkColor = Mcw.colors.onAccent,
            ),
        )
        Text(
            label,
            style = Mcw.type.secondary.copy(fontWeight = if (checked) FontWeight.SemiBold else FontWeight.Normal),
            color = if (enabled) Mcw.colors.text else Mcw.colors.quiet,
        )
    }
}
