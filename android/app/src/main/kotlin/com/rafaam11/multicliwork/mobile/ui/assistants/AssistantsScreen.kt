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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import com.rafaam11.multicliwork.mobile.assistants.AssistantMail
import com.rafaam11.multicliwork.mobile.assistants.MailboxState
import com.rafaam11.multicliwork.mobile.assistants.Room
import com.rafaam11.multicliwork.mobile.assistants.SentGroup
import com.rafaam11.multicliwork.mobile.assistants.dayAndTime
import com.rafaam11.multicliwork.mobile.assistants.mailsFor
import com.rafaam11.multicliwork.mobile.assistants.movedAt
import com.rafaam11.multicliwork.mobile.assistants.personLabel
import com.rafaam11.multicliwork.mobile.assistants.recentMails
import com.rafaam11.multicliwork.mobile.assistants.relativeTimeKo
import com.rafaam11.multicliwork.mobile.assistants.roomsOf
import com.rafaam11.multicliwork.mobile.assistants.sentGroups
import com.rafaam11.multicliwork.mobile.assistants.sentState
import com.rafaam11.multicliwork.mobile.ui.Divider
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw
import com.rafaam11.multicliwork.mobile.ui.theme.McwSize

private const val LIST_LIMIT = 8

/**
 * Native Assistants tab: rooms ("단톡방"), sent mail batches ("보낸 일"), and recent mails ("오간 일감").
 * Mirrors `MobileAssistants.tsx` while fitting into the phone/fold scaffold.
 */
@Composable
fun AssistantsScreen(
    feed: AssistantFeedState,
    compose: AssistantComposeState,
    nowMs: Long,
    selectedRoomId: String?,
    selectedMailFile: String?,
    onCompose: () -> Unit,
    onOpenRoom: (String) -> Unit,
    onOpenMail: (String) -> Unit,
    onToggleGroup: (String) -> Unit,
    onCopy: (String) -> Unit,
    menu: @Composable () -> Unit,
) {
    val snapshot = feed.snapshot
    val mails = snapshot?.mails ?: emptyList()
    val rooms = remember(mails) { roomsOf(mails) }
    val sent = remember(mails) { sentGroups(mails, LIST_LIMIT) }
    val recent = remember(mails, nowMs) { mailsFor(recentMails(mails, nowMs)).take(LIST_LIMIT) }
    var showAllRooms by remember { mutableStateOf(false) }

    val status = feed.statusBanner()
    val canCompose = feed.mailboxProblem() == null

    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            title = "비서",
            subtitle = feed.activeHostName,
            actions = {
                Text(
                    "우편 쓰기",
                    style = Mcw.type.secondaryStrong,
                    color = if (canCompose) Mcw.colors.accent else Mcw.colors.quiet,
                    modifier = Modifier
                        .border(
                            1.dp,
                            if (canCompose) Mcw.colors.accent.copy(alpha = 0.6f) else Mcw.colors.line,
                            RoundedCornerShape(8.dp),
                        )
                        .clickable(enabled = canCompose, role = Role.Button, onClick = onCompose)
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                )
                menu()
            },
        )
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (status != null) {
                item(key = "status") { StatusBanner(status) }
            }
            if (snapshot?.state == MailboxState.READY) {
                if (snapshot.broken > 0) {
                    item(key = "broken") {
                        Text(
                            "읽지 못한 파일 ${snapshot.broken}개",
                            style = Mcw.type.secondary,
                            color = Mcw.colors.amber,
                        )
                    }
                }

                // 1. 단톡방
                item(key = "sec-rooms") { SectionHeading("단톡방") }
                if (rooms.isEmpty()) {
                    item(key = "rooms-empty") {
                        EmptyNote("아직 방이 없습니다. 우편을 쓰면 방이 생깁니다.")
                    }
                } else {
                    val shownRooms = if (showAllRooms) rooms else rooms.take(LIST_LIMIT)
                    items(shownRooms, key = { "room/${it.id}" }) { room ->
                        RoomRow(
                            room = room,
                            nowMs = nowMs,
                            selected = room.id == selectedRoomId,
                            onClick = { onOpenRoom(room.id) },
                        )
                    }
                    if (!showAllRooms && rooms.size > LIST_LIMIT) {
                        item(key = "rooms-more") {
                            Text(
                                "더 보기 (${rooms.size - LIST_LIMIT}개 더)",
                                style = Mcw.type.secondaryStrong,
                                color = Mcw.colors.accent,
                                modifier = Modifier
                                    .clickable(role = Role.Button) { showAllRooms = true }
                                    .padding(vertical = 6.dp, horizontal = 4.dp),
                            )
                        }
                    }
                }

                // 2. 보낸 일
                item(key = "sec-sent") {
                    Spacer(Modifier.height(4.dp))
                    SectionHeading("보낸 일")
                }
                if (sent.isEmpty()) {
                    item(key = "sent-empty") { EmptyNote("아직 보낸 일이 없습니다.") }
                } else {
                    items(sent, key = { "sent/${it.group}" }) { group ->
                        SentGroupCard(
                            group = group,
                            expanded = compose.openGroup == group.group,
                            justSent = compose.justSent == group.group,
                            nowMs = nowMs,
                            onToggle = { onToggleGroup(group.group) },
                            onOpenRoom = { onOpenRoom(group.room ?: group.group) },
                            onOpenMail = onOpenMail,
                            onCopy = onCopy,
                        )
                    }
                }

                // 3. 오간 일감
                item(key = "sec-recent") {
                    Spacer(Modifier.height(4.dp))
                    SectionHeading("오간 일감")
                }
                if (recent.isEmpty()) {
                    item(key = "recent-empty") { EmptyNote("아직 오간 일감이 없습니다.") }
                } else {
                    items(recent, key = { "mail/${it.file}" }) { mail ->
                        RecentMailRow(
                            mail = mail,
                            nowMs = nowMs,
                            selected = mail.file == selectedMailFile,
                            onClick = { onOpenMail(mail.file) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SectionHeading(title: String) {
    Text(title, style = Mcw.type.panel, color = Mcw.colors.text, modifier = Modifier.padding(top = 2.dp))
}

@Composable
private fun EmptyNote(text: String) {
    Text(text, style = Mcw.type.secondary, color = Mcw.colors.quiet, modifier = Modifier.padding(vertical = 4.dp))
}

@Composable
private fun RoomRow(room: Room, nowMs: Long, selected: Boolean, onClick: () -> Unit) {
    val bg = if (selected) Mcw.colors.hover else Mcw.colors.surface
    val border = if (selected) Mcw.colors.accent else Mcw.colors.line
    Row(
        Modifier
            .fillMaxWidth()
            .background(bg, RoundedCornerShape(McwSize.cardRadius))
            .border(1.dp, border, RoundedCornerShape(McwSize.cardRadius))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for (assistant in room.assistants) AssistantBadge(assistant.id)
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                room.title,
                style = Mcw.type.uiStrong,
                color = Mcw.colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val timeText = if (room.lastAtExact) relativeTimeKo(room.lastAt, nowMs) else dayAndTime(room.lastAt, false)
            Text(
                "답 ${room.answered}/${room.asked} · $timeText",
                style = Mcw.type.secondary,
                color = Mcw.colors.muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun SentGroupCard(
    group: SentGroup,
    expanded: Boolean,
    justSent: Boolean,
    nowMs: Long,
    onToggle: () -> Unit,
    onOpenRoom: () -> Unit,
    onOpenMail: (String) -> Unit,
    onCopy: (String) -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .background(Mcw.colors.surface, RoundedCornerShape(McwSize.cardRadius))
            .border(1.dp, Mcw.colors.line, RoundedCornerShape(McwSize.cardRadius)),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button, onClick = onToggle)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (item in group.items) AssistantBadge(item.assistant.id)
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    group.title,
                    style = Mcw.type.uiStrong,
                    color = Mcw.colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val prefix = if (group.room != null) "이어 말함. " else ""
                val summary = group.items.joinToString(", ") { "${it.assistant.label} ${sentState(it.mail, it.replies)}" }
                Text(
                    "$prefix$summary",
                    style = Mcw.type.secondary,
                    color = Mcw.colors.muted,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Text(group.whenText, style = Mcw.type.caption, color = Mcw.colors.quiet)
        }

        if (expanded) {
            Divider(vertical = false)
            Column(
                Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (justSent) {
                    Text(
                        "우편함 폴더에 넣었습니다. Drive 동기화 뒤 비서가 읽을 수 있습니다.",
                        style = Mcw.type.secondary,
                        color = Mcw.colors.teal,
                    )
                }
                for (item in group.items) {
                    val stateText = sentState(item.mail, item.replies)
                    val color = mailStatusColor(item.mail.status, answered = item.replies.isNotEmpty())
                    Column(
                        Modifier
                            .fillMaxWidth()
                            .background(Mcw.colors.raised, RoundedCornerShape(8.dp))
                            .border(1.dp, Mcw.colors.line, RoundedCornerShape(8.dp))
                            .padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            AssistantBadge(item.assistant.id, sizeDp = 18)
                            Text(item.assistant.label, style = Mcw.type.uiStrong, color = Mcw.colors.text, modifier = Modifier.weight(1f))
                            StatusPill(stateText, color)
                        }
                        if (item.replies.isEmpty()) {
                            WakeCopyRow(item.assistant, item.mail, onCopy)
                        } else {
                            for (reply in item.replies) {
                                Row(
                                    Modifier
                                        .fillMaxWidth()
                                        .clickable(role = Role.Button) { onOpenMail(reply.file) }
                                        .padding(vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        reply.title,
                                        style = Mcw.type.secondaryStrong,
                                        color = Mcw.colors.accent,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        relativeTimeKo(movedAt(reply), nowMs),
                                        style = Mcw.type.caption,
                                        color = Mcw.colors.quiet,
                                    )
                                }
                            }
                        }
                    }
                }
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                    Text(
                        "방에서 보기",
                        style = Mcw.type.secondaryStrong,
                        color = Mcw.colors.accent,
                        modifier = Modifier
                            .clickable(role = Role.Button, onClick = onOpenRoom)
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun RecentMailRow(mail: AssistantMail, nowMs: Long, selected: Boolean, onClick: () -> Unit) {
    val bg = if (selected) Mcw.colors.hover else Mcw.colors.surface
    val border = if (selected) Mcw.colors.accent else Mcw.colors.line
    Row(
        Modifier
            .fillMaxWidth()
            .background(bg, RoundedCornerShape(McwSize.cardRadius))
            .border(1.dp, border, RoundedCornerShape(McwSize.cardRadius))
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AssistantBadge(mail.from)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                mail.title.ifBlank { mail.file },
                style = Mcw.type.uiStrong,
                color = Mcw.colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                "${personLabel(mail.from)} → ${personLabel(mail.to)} · ${relativeTimeKo(movedAt(mail), nowMs)}",
                style = Mcw.type.secondary,
                color = Mcw.colors.muted,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        StatusPill(mail.status.label, mailStatusColor(mail.status))
    }
}
