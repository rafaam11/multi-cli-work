package com.rafaam11.multicliwork.mobile.ui.assistants

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.assistants.AssistantComposeState
import com.rafaam11.multicliwork.mobile.assistants.AssistantFeedState
import com.rafaam11.multicliwork.mobile.assistants.AssistantId
import com.rafaam11.multicliwork.mobile.assistants.AssistantMailStatus
import com.rafaam11.multicliwork.mobile.assistants.AttentionKind
import com.rafaam11.multicliwork.mobile.assistants.ComposeDraft
import com.rafaam11.multicliwork.mobile.assistants.Room
import com.rafaam11.multicliwork.mobile.assistants.RoomAnswer
import com.rafaam11.multicliwork.mobile.assistants.RoomDelivery
import com.rafaam11.multicliwork.mobile.assistants.RoomSaying
import com.rafaam11.multicliwork.mobile.assistants.answerPreview
import com.rafaam11.multicliwork.mobile.assistants.attentionKind
import com.rafaam11.multicliwork.mobile.assistants.dayAndTime
import com.rafaam11.multicliwork.mobile.assistants.groupOfTask
import com.rafaam11.multicliwork.mobile.assistants.roomsOf
import com.rafaam11.multicliwork.mobile.assistants.sentState
import com.rafaam11.multicliwork.mobile.ui.Divider
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize

/**
 * Native Room thread + inline follow-up composer (including the "공유 회의록" toggle).
 * Mirrors `MobileRoom.tsx` + `RoomThread.tsx` + `RoomCompose.tsx`.
 */
@Composable
fun RoomScreen(
    roomId: String,
    feed: AssistantFeedState,
    compose: AssistantComposeState,
    nowMs: Long,
    wide: Boolean,
    onBack: () -> Unit,
    onStartRoomDraft: (roomId: String, to: List<AssistantId>, title: String) -> Unit,
    onEdit: ((ComposeDraft) -> ComposeDraft) -> Unit,
    onSend: () -> Unit,
    onOpenMail: (String) -> Unit,
    onCopy: (String) -> Unit,
) {
    val mails = feed.snapshot?.mails ?: emptyList()
    val room = remember(mails, roomId) { roomsOf(mails).firstOrNull { it.id == roomId } }
    val status = feed.waitingReason()
    val writable = feed.writable && room != null
    val listState = rememberLazyListState()

    LaunchedEffect(roomId, room?.id) {
        if (room != null) {
            onStartRoomDraft(roomId, room.lastTo, room.title)
        }
    }

    val arrivedCount = room?.entries?.size ?: 0
    LaunchedEffect(roomId, compose.justSent, arrivedCount) {
        if (arrivedCount > 0) {
            val target = (arrivedCount - 1).coerceAtLeast(0)
            listState.animateScrollToItem(target)
        }
    }

    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            title = room?.title ?: "단톡방",
            subtitle = room?.assistants?.joinToString(", ") { it.label },
            onBack = if (!wide) onBack else null,
        )
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (room == null) {
                item(key = "missing-room") {
                    StatusBanner(status ?: "이 방의 우편이 더는 보이지 않습니다.")
                }
            } else {
                if (room.cut) {
                    item(key = "cut") {
                        Text(
                            "앞부분은 30일이 지나 보이지 않습니다.",
                            style = Mcw.type.caption,
                            color = Mcw.colors.quiet,
                            modifier = Modifier.padding(vertical = 4.dp),
                        )
                    }
                }
                items(
                    items = room.entries,
                    key = { entry ->
                        when (entry) {
                            is RoomSaying -> "say/${entry.group}"
                            is RoomAnswer -> "ans/${entry.mail.file}"
                        }
                    },
                ) { entry ->
                    when (entry) {
                        is RoomSaying -> SayingBubble(
                            saying = entry,
                            sentNow = compose.justSent == entry.group,
                            onCopy = onCopy,
                        )
                        is RoomAnswer -> AnswerBubble(
                            answer = entry,
                            room = room,
                            nowMs = nowMs,
                            onOpenMail = { onOpenMail(entry.mail.file) },
                        )
                    }
                }
            }

            item(key = "composer") {
                Spacer(Modifier.height(6.dp))
                Divider(vertical = false)
                Spacer(Modifier.height(10.dp))
                ComposeMailForm(
                    draftKey = roomId,
                    compose = compose,
                    writable = writable,
                    status = status,
                    onEdit = onEdit,
                    onSend = onSend,
                )
            }
        }
    }
}

@Composable
private fun SayingBubble(saying: RoomSaying, sentNow: Boolean, onCopy: (String) -> Unit) {
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        Column(
            Modifier
                .fillMaxWidth(0.92f)
                .background(Mcw.colors.raised, RoundedCornerShape(McwSize.cardRadius))
                .border(1.dp, Mcw.colors.accent.copy(alpha = 0.45f), RoundedCornerShape(McwSize.cardRadius))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text("나", style = Mcw.type.secondaryStrong, color = Mcw.colors.accent)
                if (saying.urgent) StatusPill("급함", Mcw.colors.red)
                if (saying.shared) StatusPill("공유", Mcw.colors.teal)
                Spacer(Modifier.weight(1f))
                Text(dayAndTime(saying.sentAt, exact = true), style = Mcw.type.caption, color = Mcw.colors.quiet)
            }
            Text(saying.message, style = Mcw.type.read, color = Mcw.colors.text)
            if (sentNow) {
                Text(
                    "우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.",
                    style = Mcw.type.caption,
                    color = Mcw.colors.teal,
                )
            }
            Divider(vertical = false)
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for (delivery in saying.deliveries) {
                    DeliveryStatusRow(delivery, onCopy)
                }
            }
        }
    }
}

@Composable
private fun DeliveryStatusRow(delivery: RoomDelivery, onCopy: (String) -> Unit) {
    val answered = delivery.replies.isNotEmpty()
    val passed = !answered && delivery.followedUp
    val statusText = if (passed) "이어 말함" else sentState(delivery.mail, delivery.replies)
    val statusColor = if (passed) Mcw.colors.quiet else mailStatusColor(delivery.mail.status, answered = answered)

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AssistantBadge(delivery.assistant.id, sizeDp = 18)
            Text(delivery.assistant.label, style = Mcw.type.secondaryStrong, color = Mcw.colors.text, modifier = Modifier.weight(1f))
            StatusPill(statusText, statusColor)
        }
        if (!answered && !passed) {
            if (delivery.mail.status == AssistantMailStatus.REVIEW) {
                Text("승인은 대화창에서", style = Mcw.type.caption, color = Mcw.colors.amber)
            }
            WakeCopyRow(delivery.assistant, delivery.mail, onCopy)
        }
    }
}

private fun quoteOf(answer: RoomAnswer, room: Room): String {
    val saying = answer.saying
    if (saying != null) return saying.message.trim().lineSequence().firstOrNull().orEmpty()
    return if (room.cut && groupOfTask(answer.mail.parentTask) == room.id) {
        "지금은 보이지 않는 말의 답입니다."
    } else {
        "어느 말의 답인지 적혀 있지 않습니다."
    }
}

@Composable
private fun AnswerBubble(answer: RoomAnswer, room: Room, nowMs: Long, onOpenMail: () -> Unit) {
    var expanded by remember(answer.mail.file) { mutableStateOf(false) }
    val preview = remember(answer.mail.sections) { answerPreview(answer.mail.sections) }
    val need = remember(answer.mail, nowMs) { attentionKind(answer.mail, nowMs) }

    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterStart) {
        Column(
            Modifier
                .fillMaxWidth(0.92f)
                .background(Mcw.colors.surface, RoundedCornerShape(McwSize.cardRadius))
                .border(1.dp, Mcw.colors.line, RoundedCornerShape(McwSize.cardRadius))
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AssistantBadge(answer.assistant.id, sizeDp = 20)
                Text(answer.assistant.label, style = Mcw.type.uiStrong, color = Mcw.colors.text, modifier = Modifier.weight(1f))
                Text(dayAndTime(answer.mail.sentAt, answer.mail.sentAtExact), style = Mcw.type.caption, color = Mcw.colors.quiet)
            }
            Text(
                quoteOf(answer, room),
                style = Mcw.type.caption,
                color = Mcw.colors.muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Mcw.colors.bg, RoundedCornerShape(6.dp))
                    .padding(horizontal = 8.dp, vertical = 5.dp),
            )
            if (need == AttentionKind.APPROVE || need == AttentionKind.NEXT_STEP) {
                StatusPill("승인은 대화창에서", Mcw.colors.amber)
            } else if (need == AttentionKind.BLOCKED) {
                StatusPill("막힘", Mcw.colors.red)
            }

            if (preview.sections.isEmpty()) {
                Text("본문이 없습니다. 우편에서 확인하세요.", style = Mcw.type.secondary, color = Mcw.colors.quiet)
            } else {
                MailSectionsView(if (expanded) answer.mail.sections else preview.sections)
            }

            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(14.dp, Alignment.End),
            ) {
                if (preview.more) {
                    Text(
                        if (expanded) "접기" else "더 보기",
                        style = Mcw.type.secondaryStrong,
                        color = Mcw.colors.muted,
                        modifier = Modifier
                            .clickable(role = Role.Button) { expanded = !expanded }
                            .padding(vertical = 4.dp),
                    )
                }
                Text(
                    "우편 열기",
                    style = Mcw.type.secondaryStrong,
                    color = Mcw.colors.accent,
                    modifier = Modifier
                        .clickable(role = Role.Button, onClick = onOpenMail)
                        .padding(vertical = 4.dp),
                )
            }
        }
    }
}
