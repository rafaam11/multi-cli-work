package com.rafaam11.multicliwork.mobile.ui.assistants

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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.assistants.AssistantFeedState
import com.rafaam11.multicliwork.mobile.assistants.AssistantMail
import com.rafaam11.multicliwork.mobile.assistants.movedAt
import com.rafaam11.multicliwork.mobile.assistants.personLabel
import com.rafaam11.multicliwork.mobile.assistants.relativeTimeKo
import com.rafaam11.multicliwork.mobile.ui.Divider
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader
import com.rafaam11.multicliwork.mobile.ui.theme.Mcw

/** Full mail view with selectable sections; preserves the last-seen copy if the mail leaves the snapshot. */
@Composable
fun MailDetailScreen(
    file: String,
    fromRoomId: String?,
    feed: AssistantFeedState,
    nowMs: Long,
    wide: Boolean,
    onBack: () -> Unit,
) {
    val live = feed.snapshot?.mails?.firstOrNull { it.file == file }
    var remembered by remember(file) { mutableStateOf<AssistantMail?>(live) }
    if (live != null && live != remembered) {
        remembered = live
    }
    val mail = live ?: remembered

    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            title = "우편",
            onBack = if (!wide || fromRoomId != null) onBack else null,
        )
        if (mail == null) {
            Column(Modifier.fillMaxSize().padding(16.dp)) {
                Text("목록에서 우편을 골라 주세요.", style = Mcw.type.ui, color = Mcw.colors.quiet)
            }
            return
        }
        SelectionContainer {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(mail.title.ifBlank { mail.file }, style = Mcw.type.title, color = Mcw.colors.text)
                Row(
                    Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        "${personLabel(mail.from)}에서 ${personLabel(mail.to)}에게",
                        style = Mcw.type.secondaryStrong,
                        color = Mcw.colors.muted,
                    )
                    Text(relativeTimeKo(movedAt(mail), nowMs), style = Mcw.type.caption, color = Mcw.colors.quiet)
                    StatusPill(mail.status.label, mailStatusColor(mail.status))
                }
                Divider(vertical = false)
                if (mail.sections.isEmpty()) {
                    Text("본문이 없습니다.", style = Mcw.type.secondary, color = Mcw.colors.quiet)
                } else {
                    MailSectionsView(mail.sections)
                }
            }
        }
    }
}
