package com.rafaam11.multicliwork.mobile.assistants

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.text.Normalizer
import java.time.LocalDateTime

/** The four assistants sharing the Drive handoff mailbox (src/shared/assistant-types.ts). */
enum class AssistantId(
    val id: String,
    val label: String,
    val nickname: String,
    val axis: String,
    val opensMailbox: Boolean,
) {
    PICKLE("pickle", "피클", "메타몽", "일상활동", true),
    MUSE("muse", "Meta Muse", "팬텀", "생산활동", true),
    DUET("duet", "Claude Duet", "고라파덕", "코딩활동", false),
    DOTS("dots", "GPT DOTS", "야돈", "연구활동", true),
    ;

    companion object {
        val COMPOSE_ORDER: List<AssistantId> = listOf(DUET, DOTS, MUSE, PICKLE)

        fun fromId(value: String?): AssistantId? = entries.firstOrNull { it.id == value }

        fun inOrder(ids: Iterable<AssistantId>): List<AssistantId> {
            val set = ids.toSet()
            return COMPOSE_ORDER.filter { it in set }
        }
    }
}

const val ME = "jinmin"
const val ASSISTANTS_CAPABILITY = "assistants-v1"
const val TITLE_LIMIT = 80
const val MESSAGE_LIMIT = 8_000
const val NEW_ROOM = "new"

/** First sentence in "현재까지 확인한 내용" marking a shared-minutes follow-up mail. */
const val SHARED_NOTE = "공유 회의록으로 이어 말하는 우편이다."
const val SHARED_COMPOSE_NOTE =
    "받는 비서가 이 방에서 다른 비서와 주고받은 우편까지 읽습니다. 회사·병원·개인 자료가 오간 방에서는 끄세요."
const val WAKE_POINTER = "우편함의 이 우편을 읽고 진행해 주세요."

enum class AssistantMailStatus(val wire: String, val label: String) {
    PENDING("pending", "안 읽음"),
    IN_PROGRESS("in_progress", "진행 중"),
    BLOCKED("blocked", "막힘"),
    REVIEW("review", "승인 필요"),
    COMPLETED("completed", "끝남"),
    ARCHIVED("archived", "보관됨"),
    ;

    val isOpen: Boolean get() = this != COMPLETED && this != ARCHIVED

    companion object {
        fun fromWire(value: String?): AssistantMailStatus? = entries.firstOrNull { it.wire == value }
    }
}

data class AssistantMailSection(val heading: String, val body: String)

data class AssistantMail(
    val file: String,
    val archived: Boolean,
    val taskId: String?,
    val parentTask: String?,
    val from: String,
    val to: String,
    val status: AssistantMailStatus,
    val priority: String?,
    val title: String,
    val sentAt: String,
    val sentAtExact: Boolean,
    val updatedAt: String,
    val sections: List<AssistantMailSection>,
)

enum class MailboxState(val wire: String) {
    OFF("off"),
    MISSING("missing"),
    READY("ready"),
    ;

    companion object {
        fun fromWire(value: String?): MailboxState? = entries.firstOrNull { it.wire == value }
    }
}

data class RemoteAssistantSnapshot(
    val state: MailboxState,
    val writable: Boolean,
    val checkedAt: String?,
    val mails: List<AssistantMail>,
    val broken: Int,
    val run: String,
)

data class SendMailInput(
    val to: List<AssistantId>,
    val title: String,
    val message: String,
    val urgent: Boolean,
    val group: String? = null,
    val room: String? = null,
    val shared: Boolean = false,
) {
    /** Exact wire object accepted by PC `ipc-validation.ts#sendMailInput`. */
    fun toJson(): JsonObject = buildJsonObject {
        put("to", JsonArray(to.map { JsonPrimitive(it.id) }))
        put("title", title)
        put("message", message)
        put("urgent", urgent)
        if (group != null) put("group", group)
        if (room != null) put("room", room)
        if (room != null && shared) put("shared", true)
    }

    /** Stable identity matching `mail-sender.ts#inputKey` so edits are detected accurately. */
    fun identityKey(): String = buildJsonObject {
        put("to", JsonArray(to.map { JsonPrimitive(it.id) }))
        put("title", title)
        put("message", message)
        put("urgent", urgent)
        put("group", group ?: "")
        put("room", room ?: "")
        put("shared", room != null && shared)
    }.toString()
}

data class SendMailResult(
    val to: AssistantId,
    val file: String?,
    /** "conflict", "failed", or null on success. */
    val error: String?,
)

data class SendMailOutcome(
    val group: String,
    val results: List<SendMailResult>,
)

sealed interface RemoteSendResult {
    data class Ok(val outcome: SendMailOutcome) : RemoteSendResult
    data class Fail(val message: String) : RemoteSendResult
}

private val CTRL_OR_SPACE = Regex("[\\s\\u0000-\\u001f\\u007f]+")
private val CRLF = Regex("\\r\\n?")
private val MAIL_GROUP_RE = Regex("^(\\d{4})(\\d{2})(\\d{2})-(\\d{2})(\\d{2})(\\d{2})$")

fun cleanTitle(raw: String): String =
    Normalizer.normalize(raw, Normalizer.Form.NFC).replace(CTRL_OR_SPACE, " ").trim()

fun cleanMessage(raw: String): String =
    Normalizer.normalize(raw, Normalizer.Form.NFC).replace(CRLF, "\n").trim()

/** Validates `YYYYMMDD-HHMMSS` as a real calendar date and time. */
fun isMailGroup(value: String): Boolean {
    val match = MAIL_GROUP_RE.matchEntire(value) ?: return false
    val (y, mo, d, h, mi, s) = match.destructured
    return runCatching {
        val dt = LocalDateTime.of(y.toInt(), mo.toInt(), d.toInt(), h.toInt(), mi.toInt(), s.toInt())
        "%04d%02d%02d-%02d%02d%02d".format(dt.year, dt.monthValue, dt.dayOfMonth, dt.hour, dt.minute, dt.second) == value
    }.getOrDefault(false)
}

fun groupOf(mail: AssistantMail): String? {
    if (mail.from != ME || mail.taskId == null) return null
    val group = mail.taskId.take(15)
    return if (isMailGroup(group) && mail.taskId == "$group-${mail.to}") group else null
}

fun groupOfTask(taskId: String?): String? {
    if (taskId == null || taskId.length <= 16) return null
    val group = taskId.take(15)
    return if (isMailGroup(group) && taskId[15] == '-' && AssistantId.fromId(taskId.substring(16)) != null) group else null
}

fun roomIdOf(mail: AssistantMail): String? {
    val group = groupOf(mail) ?: return null
    return groupOfTask(mail.parentTask) ?: group
}

fun personLabel(person: String): String {
    AssistantId.fromId(person)?.let { return it.label }
    return when (person) {
        "all" -> "모두"
        ME -> "나"
        else -> person
    }
}
