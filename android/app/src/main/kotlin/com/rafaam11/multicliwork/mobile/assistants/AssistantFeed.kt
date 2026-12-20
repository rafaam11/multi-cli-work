package com.rafaam11.multicliwork.mobile.assistants

import com.rafaam11.multicliwork.mobile.notify.HostLink
import com.rafaam11.multicliwork.mobile.remote.HostView
import com.rafaam11.multicliwork.mobile.remote.Scheduler
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

const val MAIL_SEND_TIMEOUT_MS = 20_000L
const val ASSISTANTS_RELEASE_GRACE_MS = 5_000L

const val NOTICE_LOST = "들어갔는지 확인하지 못했습니다. 그대로 다시 누르면 같은 우편이 두 통 들어가지 않습니다."
const val NOTICE_LOST_EDITED =
    "앞에서 누른 우편이 들어갔는지 확인하지 못했습니다. 고쳐서 넣으면 새 우편이 됩니다. 보낸 일에서 먼저 확인하세요."
const val NOTICE_UNKNOWN = "우편이 들어갔는지 알 수 없습니다. 보낸 일에 없으면 다시 넣으세요."
const val NOTICE_NOT_SENT = "연결이 끊겨 넣지 못했습니다. 다시 연결되면 누르세요."
const val NOTICE_EARLIER_OK = "앞에서 누른 우편은 들어갔습니다. 지금 쓴 글은 그대로 있습니다."
const val NOTICE_EARLIER_PART = "앞에서 누른 우편은 일부만 들어갔습니다. 보낸 일에서 확인하세요."
const val NOTICE_EARLIER_FAILED = "앞에서 누른 우편은 들어가지 않았습니다."

data class ComposeDraft(
    val to: List<AssistantId> = emptyList(),
    val title: String = "",
    val message: String = "",
    val urgent: Boolean = false,
    val shared: Boolean = false,
)

data class PartialRetry(
    val group: String,
    val done: List<AssistantId>,
    val failed: List<SendMailResult>,
)

data class ComposeSlot(
    val draft: ComposeDraft = ComposeDraft(),
    val retry: PartialRetry? = null,
    val error: String? = null,
)

data class LostMailRequest(
    val hostId: String,
    val requestId: String,
    val run: String,
    val draftKey: String,
    val inputKey: String,
)

data class MailSenderState(
    val lost: LostMailRequest? = null,
    val earlier: String? = null,
)

data class AssistantComposeState(
    val slots: Map<String, ComposeSlot> = emptyMap(),
    val sendingKey: String? = null,
    val openGroup: String? = null,
    val justSent: String? = null,
    val senderStates: Map<String, MailSenderState> = emptyMap(),
) {
    val sending: Boolean get() = sendingKey != null

    fun slot(key: String = NEW_ROOM): ComposeSlot = slots[key] ?: ComposeSlot()

    fun senderState(key: String = NEW_ROOM): MailSenderState = senderStates[key] ?: MailSenderState()

    fun draftInput(key: String = NEW_ROOM): SendMailInput {
        val s = slot(key)
        val inRoom = key != NEW_ROOM
        return SendMailInput(
            to = AssistantId.inOrder(s.draft.to),
            title = s.draft.title,
            message = s.draft.message,
            urgent = s.draft.urgent,
            group = s.retry?.group,
            room = if (inRoom) key else null,
            shared = inRoom && s.draft.shared,
        )
    }

    fun noticeFor(key: String = NEW_ROOM): String? {
        val state = senderState(key)
        val lost = state.lost ?: return state.earlier
        return if (lost.inputKey == draftInput(key).identityKey()) NOTICE_LOST else NOTICE_LOST_EDITED
    }
}

data class AssistantFeedState(
    val activeHostId: String? = null,
    val activeHostName: String? = null,
    val snapshot: RemoteAssistantSnapshot? = null,
    /** True only after the active connection delivered a fresh snapshot. */
    val ready: Boolean = false,
    /** True while waiting for an `assistants-v1` host to reconnect. */
    val reconnecting: Boolean = false,
    /** True when at least one PC is open, but none advertise `assistants-v1`. */
    val unsupported: Boolean = false,
) {
    /** Reason the mailbox cannot be used right now, or null when usable. */
    fun mailboxProblem(): String? {
        if (unsupported && snapshot == null) return "PC에서 비서 우편함을 켜거나 PC를 업데이트하세요."
        val s = snapshot ?: return "불러오는 중"
        return when (s.state) {
            MailboxState.OFF -> "PC 설정에서 비서 우편함이 꺼져 있습니다."
            MailboxState.MISSING -> "우편함을 연결하면 보입니다."
            MailboxState.READY -> if (s.writable) null else "비서들의 우편함이 아닌 것 같습니다"
        }
    }

    fun statusBanner(): String? = when {
        reconnecting -> "PC와 다시 연결하는 중"
        unsupported -> "PC에서 비서 우편함을 켜거나 PC를 업데이트하세요."
        else -> mailboxProblem()
    }

    fun waitingReason(): String? = statusBanner() ?: if (ready) null else "불러오는 중"

    val writable: Boolean get() = waitingReason() == null
}

fun canSendDraft(draft: ComposeDraft): Boolean {
    if (draft.to.isEmpty()) return false
    val titleLen = cleanTitle(draft.title).length
    if (titleLen == 0 || titleLen > TITLE_LIMIT) return false
    val msgLen = cleanMessage(draft.message).length
    return msgLen in 1..MESSAGE_LIMIT
}

fun sendResultFailureText(result: SendMailResult): String =
    if (result.error == "conflict") "쓰다가 끊긴 파일이 있어 넣지 않았습니다: ${result.file ?: ""}"
    else "${result.to.label}에게 넣지 못했습니다."

/**
 * Manages the single active `assistants-v1` subscription across paired PCs (with automatic failover)
 * and duplicate-safe mail composition/sending (1:1 with `mail-sender.ts` + `compose-store.ts`, extended
 * to bind lost requests to their originating PC so retries never duplicate mail across two PCs).
 * Call everything on the [scheduler]'s thread.
 */
class AssistantFeed(
    private val hosts: () -> List<HostView>,
    private val send: (hostId: String, message: JsonObject) -> Boolean,
    private val scheduler: Scheduler,
    private val newId: () -> String,
    private val timeoutMs: Long = MAIL_SEND_TIMEOUT_MS,
) {
    private class PendingSend(
        val hostId: String,
        val requestId: String,
        val run: String,
        val draftKey: String,
        val inputKey: String,
        val timeout: Runnable,
    )

    private val owners = mutableSetOf<String>()
    private var lingering = false
    private val letGo = Runnable {
        lingering = false
        syncSubscription()
    }

    private var subscribedHostId: String? = null
    private var hostRuns = mutableMapOf<String, String>()
    private var pending: PendingSend? = null

    private val feedState = MutableStateFlow(AssistantFeedState())
    val feed: StateFlow<AssistantFeedState> = feedState

    private val composeState = MutableStateFlow(AssistantComposeState())
    val compose: StateFlow<AssistantComposeState> = composeState

    /** Optional hook invoked when a draft finishes sending with zero failed recipients. */
    var onSent: (draftKey: String, group: String) -> Unit = { _, _ -> }

    fun acquire(owner: String) {
        scheduler.cancel(letGo)
        lingering = false
        owners += owner
        syncSubscription()
    }

    fun release(owner: String) {
        if (!owners.remove(owner) || owners.isNotEmpty()) return
        lingering = true
        scheduler.cancel(letGo)
        scheduler.postDelayed(letGo, ASSISTANTS_RELEASE_GRACE_MS)
    }

    /** Called by Connections whenever host link states or the host list changes. */
    fun onHostsUpdated() {
        val current = hosts().associateBy { it.hostId }
        val activePending = pending
        if (activePending != null && current[activePending.hostId]?.link != HostLink.State.OPEN) {
            losePending()
        }
        // Any host completely removed from the paired list can no longer deduplicate lost requests.
        val knownIds = current.keys
        val dropped = composeState.value.senderStates.values
            .mapNotNull { it.lost?.hostId }
            .filter { it !in knownIds }
            .toSet()
        for (hostId in dropped) giveUpHost(hostId)
        hostRuns.keys.retainAll(knownIds)
        syncSubscription()
    }

    /** Called when a PC completes hello/welcome (including reconnects). */
    fun onWelcome(hostId: String, capabilities: Set<String>) {
        if (hostId == subscribedHostId) {
            if (ASSISTANTS_CAPABILITY in capabilities && isWanted()) {
                feedState.value = feedState.value.copy(ready = false, reconnecting = false, unsupported = false)
                send(hostId, buildJsonObject { put("type", "assistants-subscribe") })
            } else {
                subscribedHostId = null
                syncSubscription()
            }
            return
        }
        syncSubscription()
    }

    /** Called when a PC revokes this phone's token. */
    fun onRevoked(hostId: String) {
        hostRuns.remove(hostId)
        giveUpHost(hostId)
        if (subscribedHostId == hostId) {
            subscribedHostId = null
        }
        syncSubscription()
    }

    fun onSnapshot(hostId: String, snapshot: RemoteAssistantSnapshot) {
        hostRuns[hostId] = snapshot.run
        if (hostId != subscribedHostId) return
        val hostName = hosts().firstOrNull { it.hostId == hostId }?.name ?: feedState.value.activeHostName
        feedState.value = feedState.value.copy(
            activeHostId = hostId,
            activeHostName = hostName,
            snapshot = snapshot,
            ready = true,
            reconnecting = false,
            unsupported = false,
        )
    }

    fun onSentResult(hostId: String, requestId: String, result: RemoteSendResult) {
        val active = pending
        if (active != null && active.hostId == hostId && active.requestId == requestId) {
            takePending()
            settleActive(active.draftKey, result)
            return
        }
        val lost = composeState.value.senderStates.values
            .mapNotNull { it.lost }
            .firstOrNull { it.hostId == hostId && it.requestId == requestId }
            ?: return
        answeredLate(lost, result)
    }

    // ---- Compose store actions ----

    fun editDraft(key: String = NEW_ROOM, transform: (ComposeDraft) -> ComposeDraft) {
        val cur = composeState.value
        if (cur.sending) return
        val slot = cur.slot(key)
        val nextDraft = transform(slot.draft)
        composeState.value = cur.copy(
            slots = cur.slots + (key to slot.copy(draft = nextDraft, retry = null, error = null)),
        )
    }

    fun startRoomDraft(room: String, to: List<AssistantId>, title: String) {
        val cur = composeState.value
        if (room in cur.slots) return
        composeState.value = cur.copy(
            slots = cur.slots + (room to ComposeSlot(draft = ComposeDraft(to = AssistantId.inOrder(to), title = title))),
        )
    }

    fun toggleGroup(group: String) {
        val cur = composeState.value
        composeState.value = cur.copy(
            openGroup = if (cur.openGroup == group) null else group,
            justSent = null,
        )
    }

    /** Sends the draft for [key]. Returns false if rejected synchronously (invalid/busy/offline). */
    fun sendDraft(key: String = NEW_ROOM): Boolean {
        val cur = composeState.value
        if (cur.sending) return false
        val slot = cur.slot(key)
        if (!canSendDraft(slot.draft)) return false

        val input = cur.draftInput(key)
        val inputKey = input.identityKey()
        val sender = cur.senderState(key)
        val lost = sender.lost
        val reusingLost = lost != null && lost.inputKey == inputKey

        // Clear any prior `earlier` banner on a fresh send attempt.
        updateSenderState(key, sender.copy(earlier = null))

        val targetHostId: String
        val requestId: String
        val run: String
        if (reusingLost) {
            targetHostId = lost.hostId
            requestId = lost.requestId
            run = lost.run
            val hostOpen = hosts().any { it.hostId == targetHostId && it.link == HostLink.State.OPEN }
            if (!hostOpen) {
                applyFailure(key, NOTICE_NOT_SENT)
                return false
            }
        } else {
            val active = feedState.value
            val activeHost = active.activeHostId
            val activeRun = active.snapshot?.run
            if (!active.ready || activeHost == null || activeRun == null) {
                applyFailure(key, NOTICE_NOT_SENT)
                return false
            }
            targetHostId = activeHost
            requestId = newId()
            run = activeRun
        }

        val wire = buildJsonObject {
            put("type", "assistants-send")
            put("requestId", requestId)
            put("run", run)
            put("mail", input.toJson())
        }
        if (!send(targetHostId, wire)) {
            applyFailure(key, NOTICE_NOT_SENT)
            return false
        }

        updateSenderState(key, MailSenderState())
        val updated = composeState.value
        composeState.value = updated.copy(
            slots = updated.slots + (key to updated.slot(key).copy(error = null)),
            sendingKey = key,
        )
        val timeout = Runnable { losePending() }
        pending = PendingSend(targetHostId, requestId, run, key, inputKey, timeout)
        scheduler.postDelayed(timeout, timeoutMs)
        return true
    }

    // ---- Internal helpers ----

    private fun isWanted(): Boolean = owners.isNotEmpty() || lingering

    private fun syncSubscription() {
        val allHosts = hosts()
        val openHosts = allHosts.filter { it.link == HostLink.State.OPEN }
        val capableOpen = openHosts.filter { ASSISTANTS_CAPABILITY in it.capabilities }

        if (!isWanted()) {
            val old = subscribedHostId
            if (old != null) {
                send(old, buildJsonObject { put("type", "assistants-unsubscribe") })
                subscribedHostId = null
            }
            feedState.value = feedState.value.copy(ready = false, reconnecting = false)
            return
        }

        val currentSub = subscribedHostId
        if (currentSub != null && capableOpen.any { it.hostId == currentSub }) {
            val name = capableOpen.first { it.hostId == currentSub }.name
            if (feedState.value.activeHostName != name || feedState.value.reconnecting || feedState.value.unsupported) {
                feedState.value = feedState.value.copy(activeHostName = name, reconnecting = false, unsupported = false)
            }
            return
        }

        if (currentSub != null) {
            send(currentSub, buildJsonObject { put("type", "assistants-unsubscribe") })
            subscribedHostId = null
        }

        val next = capableOpen.firstOrNull()
        if (next != null) {
            subscribedHostId = next.hostId
            feedState.value = feedState.value.copy(
                activeHostId = next.hostId,
                activeHostName = next.name,
                ready = false,
                reconnecting = false,
                unsupported = false,
            )
            send(next.hostId, buildJsonObject { put("type", "assistants-subscribe") })
        } else {
            val anyOpen = openHosts.isNotEmpty()
            val anyPaired = allHosts.isNotEmpty()
            feedState.value = feedState.value.copy(
                activeHostId = null,
                activeHostName = null,
                ready = false,
                reconnecting = anyPaired && !anyOpen,
                unsupported = anyOpen,
            )
        }
    }

    private fun takePending(): PendingSend? {
        val current = pending ?: return null
        scheduler.cancel(current.timeout)
        pending = null
        return current
    }

    private fun settleActive(draftKey: String, result: RemoteSendResult) {
        when (result) {
            is RemoteSendResult.Ok -> {
                if (applyOutcome(draftKey, result.outcome)) onSent(draftKey, result.outcome.group)
            }
            is RemoteSendResult.Fail -> applyFailure(draftKey, result.message)
        }
    }

    private fun answeredLate(lost: LostMailRequest, result: RemoteSendResult) {
        val key = lost.draftKey
        val currentInputKey = composeState.value.draftInput(key).identityKey()
        if (currentInputKey != lost.inputKey) {
            updateSenderState(key, MailSenderState(lost = null, earlier = earlierNotice(lost, result)))
            return
        }
        updateSenderState(key, MailSenderState())
        settleActive(key, result)
    }

    private fun earlierNotice(lost: LostMailRequest, result: RemoteSendResult): String = when (result) {
        is RemoteSendResult.Fail -> if (lost.run == hostRuns[lost.hostId]) NOTICE_EARLIER_FAILED else result.message
        is RemoteSendResult.Ok -> {
            val failed = result.outcome.results.count { it.error != null }
            when {
                failed == 0 -> NOTICE_EARLIER_OK
                failed == result.outcome.results.size -> NOTICE_EARLIER_FAILED
                else -> NOTICE_EARLIER_PART
            }
        }
    }

    private fun losePending() {
        val current = takePending() ?: return
        val lost = LostMailRequest(current.hostId, current.requestId, current.run, current.draftKey, current.inputKey)
        updateSenderState(current.draftKey, MailSenderState(lost = lost, earlier = null))
        applyFailure(current.draftKey, NOTICE_LOST)
    }

    private fun giveUpHost(hostId: String) {
        val active = pending
        if (active != null && active.hostId == hostId) {
            takePending()
            applyFailure(active.draftKey, NOTICE_UNKNOWN)
        }
        val affected = composeState.value.senderStates.entries
            .mapNotNull { (draftKey, state) -> state.lost?.takeIf { it.hostId == hostId }?.let { draftKey to it } }
        for ((draftKey, lost) in affected) {
            updateSenderState(draftKey, MailSenderState())
            if (composeState.value.draftInput(draftKey).identityKey() == lost.inputKey) {
                applyFailure(draftKey, NOTICE_UNKNOWN)
            }
        }
    }

    private fun applyOutcome(key: String, outcome: SendMailOutcome): Boolean {
        val cur = composeState.value
        val slot = cur.slot(key)
        val failed = outcome.results.filter { it.error != null }
        val done = (slot.retry?.done.orEmpty()) + outcome.results.filter { it.error == null }.map { it.to }
        val endedSending = if (cur.sendingKey == key) null else cur.sendingKey
        if (failed.isEmpty()) {
            val nextDraft = if (key == NEW_ROOM) {
                ComposeDraft()
            } else {
                slot.draft.copy(to = AssistantId.inOrder(done), message = "", urgent = false, shared = false)
            }
            composeState.value = cur.copy(
                slots = cur.slots + (key to ComposeSlot(draft = nextDraft, retry = null, error = null)),
                sendingKey = endedSending,
                openGroup = outcome.group,
                justSent = outcome.group,
            )
            return true
        }
        composeState.value = cur.copy(
            slots = cur.slots + (
                key to ComposeSlot(
                    draft = slot.draft.copy(to = failed.map { it.to }),
                    retry = PartialRetry(outcome.group, done, failed),
                    error = null,
                )
            ),
            sendingKey = endedSending,
        )
        return false
    }

    private fun applyFailure(key: String, message: String) {
        val cur = composeState.value
        val slot = cur.slot(key)
        val endedSending = if (cur.sendingKey == key) null else cur.sendingKey
        composeState.value = cur.copy(
            slots = cur.slots + (key to slot.copy(error = message)),
            sendingKey = endedSending,
        )
    }

    private fun updateSenderState(key: String, next: MailSenderState) {
        val cur = composeState.value
        if (cur.senderState(key) == next) return
        composeState.value = cur.copy(senderStates = cur.senderStates + (key to next))
    }
}
