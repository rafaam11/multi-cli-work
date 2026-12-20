package com.rafaam11.multicliwork.mobile.ui.assistants

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.rafaam11.multicliwork.mobile.assistants.AssistantComposeState
import com.rafaam11.multicliwork.mobile.assistants.AssistantFeedState
import com.rafaam11.multicliwork.mobile.assistants.ComposeDraft
import com.rafaam11.multicliwork.mobile.assistants.NEW_ROOM
import com.rafaam11.multicliwork.mobile.ui.ScreenHeader

/** New room composer screen. */
@Composable
fun ComposeScreen(
    feed: AssistantFeedState,
    compose: AssistantComposeState,
    wide: Boolean,
    onBack: () -> Unit,
    onEdit: ((ComposeDraft) -> ComposeDraft) -> Unit,
    onSend: () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(
            title = "우편 쓰기",
            onBack = if (!wide) onBack else null,
        )
        Column(
            Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(14.dp),
        ) {
            ComposeMailForm(
                draftKey = NEW_ROOM,
                compose = compose,
                writable = feed.writable,
                status = feed.waitingReason(),
                onEdit = onEdit,
                onSend = onSend,
            )
        }
    }
}
