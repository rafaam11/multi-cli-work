package com.rafaam11.multicliwork.mobile.notify

import com.rafaam11.multicliwork.mobile.assistants.AssistantId
import com.rafaam11.multicliwork.mobile.assistants.AssistantMail
import com.rafaam11.multicliwork.mobile.assistants.AssistantMailSection
import com.rafaam11.multicliwork.mobile.assistants.AssistantMailStatus
import com.rafaam11.multicliwork.mobile.assistants.MailboxState
import com.rafaam11.multicliwork.mobile.assistants.RemoteAssistantSnapshot
import com.rafaam11.multicliwork.mobile.assistants.RemoteSendResult
import com.rafaam11.multicliwork.mobile.assistants.SendMailOutcome
import com.rafaam11.multicliwork.mobile.assistants.SendMailResult
import com.rafaam11.multicliwork.mobile.remote.Conversation
import com.rafaam11.multicliwork.mobile.remote.Pending
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.PendingUpdate
import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.QuestionOption
import com.rafaam11.multicliwork.mobile.remote.RunningTool
import com.rafaam11.multicliwork.mobile.remote.TalkItem
import com.rafaam11.multicliwork.mobile.remote.ToolUse
import com.rafaam11.multicliwork.mobile.remote.Turn
import com.rafaam11.multicliwork.mobile.remote.TurnPreview
import com.rafaam11.multicliwork.mobile.remote.TurnText
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

/** 호스트의 RemoteSessionSummary에서 알림과 화면이 쓰는 것을 골라 읽는다. */
data class SessionSummary(val id: String, val label: String, val status: String,
    val projectName: String? = null, val cwd: String? = null, val kind: String? = null,
    val worktreeBranch: String? = null, val attention: Attention? = null,
    val updatedAt: String? = null, val hidden: Boolean = false,
    /** 마지막 요청·답의 앞부분(turns-v1). */
    val turn: TurnPreview? = null,
    /** 승인 대기일 때 무엇을 기다리는지(pending-v1). */
    val pending: Pending? = null)

/** 상태 연결이 쓰는 호스트 메시지(src/shared/remote-types.ts의 RemoteServerMessage 일부). */
sealed interface StatusMessage {
    data class Welcome(val hostName: String, val hostId: String? = null, val capabilities: Set<String> = emptySet()) : StatusMessage {
        val seenSync: Boolean get() = "session-seen-v1" in capabilities
    }
    data class Sessions(val sessions: List<SessionSummary>) : StatusMessage
    /** presence는 v1.37.0 호스트부터 온다. 없으면 null. */
    data class Status(val sessionId: String, val status: String, val presence: String?, val attention: Attention? = null,
        val pending: PendingUpdate = PendingUpdate.Unchanged) : StatusMessage
    data class Seen(val sessionId: String, val attention: Attention) : StatusMessage
    data class Title(val sessionId: String, val title: String) : StatusMessage
    data class Exit(val sessionId: String) : StatusMessage
    data class Created(val session: SessionSummary) : StatusMessage
    data class Removed(val sessionId: String) : StatusMessage
    /** turn 요청의 답(이름이 Turn 모델과 겹치지 않게). */
    data class TurnReply(val sessionId: String, val turn: Turn) : StatusMessage
    /** 보고 있는 세션의 최근 대화(conversation-v1). 읽을 기록이 없으면 null. */
    data class ConversationUpdate(val sessionId: String, val conversation: Conversation?) : StatusMessage
    /** 카드 답의 결과: sent·stale·unsupported·failed. */
    data class Answered(val requestId: String, val sessionId: String, val result: String, val message: String?) : StatusMessage
    /** 새 세션을 띄울 수 있는 폴더(id to 이름)와 에이전트(id to 이름). */
    data class Catalog(val projects: List<Pair<String, String>>, val agents: List<Pair<String, String>>) : StatusMessage
    data class Started(val sessionId: String) : StatusMessage
    /** 비서 우편함 스냅샷(assistants-v1). */
    data class Assistants(val snapshot: RemoteAssistantSnapshot) : StatusMessage
    /** 비서 우편 전송 결과(assistants-v1). */
    data class AssistantsSent(val requestId: String, val result: RemoteSendResult) : StatusMessage
    data class Error(val code: String, val message: String) : StatusMessage
}

/**
 * 호스트 메시지 해석. 서버 메시지는 추가만 되므로(remote-types.ts의 버전 규칙) 모르는 type과 필드는
 * 버린다. 쓰지 않는 메시지(터미널 출력 등)와 깨진 메시지는 null이다.
 */
object StatusMessages {
    private val json = Json { ignoreUnknownKeys = true }

    fun parse(raw: String): StatusMessage? {
        val value = runCatching { json.parseToJsonElement(raw) }.getOrNull() as? JsonObject ?: return null
        return when (value.text("type")) {
            "welcome" -> value.text("hostName")?.let { name ->
                val capabilities = (value["capabilities"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf(JsonPrimitive::isString)?.content }?.toSet()
                StatusMessage.Welcome(name, value.text("hostId"), capabilities ?: emptySet())
            }
            "sessions" -> (value["sessions"] as? JsonArray)?.let { list ->
                StatusMessage.Sessions(list.mapNotNull { (it as? JsonObject)?.let(::summary) })
            }
            "status" -> {
                val sessionId = value.text("sessionId") ?: return null
                val status = value.text("status") ?: return null
                val pending = when (val raw = value["pending"]) {
                    null -> PendingUpdate.Unchanged
                    is JsonNull -> PendingUpdate.Cleared
                    else -> pending(raw)?.let(PendingUpdate::Set) ?: PendingUpdate.Unchanged
                }
                StatusMessage.Status(sessionId, status, value.text("presence"), attention(value), pending)
            }
            "seen" -> StatusMessage.Seen(value.text("sessionId") ?: return null, attention(value) ?: return null)
            "title" -> {
                val sessionId = value.text("sessionId") ?: return null
                StatusMessage.Title(sessionId, value.text("title") ?: return null)
            }
            "exit" -> value.text("sessionId")?.let(StatusMessage::Exit)
            "created", "workspace" -> (value["session"] as? JsonObject)?.let(::summary)?.let(StatusMessage::Created)
            "removed" -> value.text("sessionId")?.let(StatusMessage::Removed)
            "turn" -> {
                val sessionId = value.text("sessionId") ?: return null
                val turn = value["turn"] as? JsonObject ?: return null
                StatusMessage.TurnReply(sessionId, Turn(turnText(turn["prompt"]), turnText(turn["reply"])))
            }
            "conversation" -> StatusMessage.ConversationUpdate(value.text("sessionId") ?: return null, (value["conversation"] as? JsonObject)?.let(::conversation))
            "answered" -> StatusMessage.Answered(
                value.text("requestId") ?: return null, value.text("sessionId") ?: return null,
                value.text("result") ?: return null, value.text("message"),
            )
            "catalog" -> StatusMessage.Catalog(pairs(value["projects"], "name"), pairs(value["agents"], "label"))
            "started" -> value.text("sessionId")?.let(StatusMessage::Started)
            "assistants" -> (value["assistants"] as? JsonObject)?.let(::assistantSnapshot)?.let(StatusMessage::Assistants)
            "assistants-sent" -> {
                val requestId = value.text("requestId") ?: return null
                val result = (value["result"] as? JsonObject)?.let(::assistantSendResult) ?: return null
                StatusMessage.AssistantsSent(requestId, result)
            }
            "error" -> StatusMessage.Error(value.text("code") ?: return null, value.string("message") ?: "")
            else -> null
        }
    }

    private fun summary(value: JsonObject): SessionSummary? {
        val id = value.text("id") ?: return null
        return SessionSummary(id, value.text("label") ?: "세션", value.text("status") ?: return null,
            value.text("projectName"), value.text("cwd"), value.text("kind"), value.text("worktreeBranch"), attention(value),
            updatedAt = value.text("updatedAt"), hidden = value.bool("hidden") == true,
            turn = turnPreview(value["turn"]), pending = value["pending"]?.let(::pending))
    }

    private fun turnPreview(element: JsonElement?): TurnPreview? {
        val turn = element as? JsonObject ?: return null
        val preview = TurnPreview(turn.text("prompt"), turn.text("promptAt"), turn.text("reply"), turn.text("replyAt"))
        return if (preview.prompt == null && preview.reply == null) null else preview
    }

    private fun turnText(element: JsonElement?): TurnText? {
        val value = element as? JsonObject ?: return null
        return TurnText(value.string("text") ?: return null, value.text("at") ?: return null, value.bool("truncated") == true)
    }

    private fun conversation(value: JsonObject): Conversation = Conversation(
        items = (value["items"] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.let(::talkItem) } ?: emptyList(),
        running = (value["running"] as? JsonObject)?.let { running -> running.text("name")?.let { RunningTool(it, running.text("target"), running.text("at")) } },
        more = value.bool("more") == true,
    )

    private fun talkItem(value: JsonObject): TalkItem? {
        val id = value.text("id") ?: return null
        return when (val role = value.text("role")) {
            "user", "assistant" -> TalkItem.Said(id, role == "user", value.string("text") ?: return null, value.bool("truncated") == true)
            "tools" -> {
                val tools = (value["tools"] as? JsonArray)?.mapNotNull { raw ->
                    (raw as? JsonObject)?.let { tool -> tool.text("name")?.let { ToolUse(it, tool.text("target")) } }
                } ?: emptyList()
                TalkItem.Tools(id, (value["count"] as? JsonPrimitive)?.intOrNull ?: tools.size, tools)
            }
            else -> null
        }
    }

    /** 깨진 pending은 통째로 버린다 — 카드가 반쯤 읽은 창에 답하지 않게. */
    private fun pending(element: JsonElement): Pending? {
        val value = element as? JsonObject ?: return null
        val kind = when (value.text("kind")) {
            null, "permission" -> PendingKind.PERMISSION
            "question" -> PendingKind.QUESTION
            "plan" -> PendingKind.PLAN
            else -> return null
        }
        val id = when (val raw = value["id"]) {
            null -> null
            else -> (raw as? JsonPrimitive)?.longOrNull?.takeIf { it >= 0 } ?: return null
        }
        val questions = when (val raw = value["questions"]) {
            null -> emptyList()
            else -> questions(raw) ?: return null
        }
        return Pending(id, kind, value.text("tool"), value.text("summary"), questions, value.text("plan"),
            answerable = value.bool("answerable") == true, truncated = value.bool("truncated") == true)
    }

    private fun questions(element: JsonElement): List<Question>? {
        val list = element as? JsonArray ?: return null
        return list.map { item ->
            val question = item as? JsonObject ?: return null
            val options = (question["options"] as? JsonArray ?: return null).map { raw ->
                val option = raw as? JsonObject ?: return null
                QuestionOption(option.string("label") ?: return null, option.string("description") ?: "")
            }
            Question(question.string("question") ?: return null, question.string("header") ?: "",
                question.bool("multiSelect") ?: return null, options)
        }
    }

    private fun pairs(element: JsonElement?, nameKey: String): List<Pair<String, String>> =
        (element as? JsonArray)?.mapNotNull { item ->
            val value = item as? JsonObject ?: return@mapNotNull null
            val id = value.text("id") ?: return@mapNotNull null
            id to (value.text(nameKey) ?: id)
        } ?: emptyList()

    private fun attention(value: JsonObject): Attention? {
        val state = value["attention"] as? JsonObject ?: return null
        val generation = (state["generation"] as? JsonPrimitive)?.longOrNull ?: return null
        val seen = (state["seenThrough"] as? JsonPrimitive)?.longOrNull ?: return null
        return if (generation >= 0 && seen in 0..generation) Attention(generation, seen) else null
    }

    private fun assistantSnapshot(value: JsonObject): RemoteAssistantSnapshot? {
        val state = MailboxState.fromWire(value.text("state")) ?: return null
        val writable = value.bool("writable") ?: return null
        val run = value.text("run") ?: return null
        val mails = (value["mails"] as? JsonArray)?.mapNotNull { (it as? JsonObject)?.let(::assistantMail) } ?: return null
        val broken = (value["broken"] as? JsonPrimitive)?.intOrNull ?: 0
        return RemoteAssistantSnapshot(state, writable, value.text("checkedAt"), mails, broken, run)
    }

    private fun assistantMail(value: JsonObject): AssistantMail? {
        val file = value.text("file") ?: return null
        val from = value.text("from") ?: return null
        val to = value.text("to") ?: return null
        val status = AssistantMailStatus.fromWire(value.text("status")) ?: return null
        val sentAt = value.text("sentAt") ?: return null
        val sections = (value["sections"] as? JsonArray)?.mapNotNull { item ->
            val section = item as? JsonObject ?: return@mapNotNull null
            AssistantMailSection(section.string("heading") ?: "", section.string("body") ?: "")
        } ?: emptyList()
        return AssistantMail(
            file = file,
            archived = value.bool("archived") == true,
            taskId = value.text("taskId"),
            parentTask = value.text("parentTask"),
            from = from,
            to = to,
            status = status,
            priority = value.text("priority"),
            title = value.string("title") ?: "",
            sentAt = sentAt,
            sentAtExact = value.bool("sentAtExact") != false,
            updatedAt = value.text("updatedAt") ?: sentAt,
            sections = sections,
        )
    }

    private fun assistantSendResult(value: JsonObject): RemoteSendResult? {
        val ok = value.bool("ok") ?: return null
        if (!ok) return RemoteSendResult.Fail(value.string("message") ?: "우편을 넣지 못했습니다.")
        val outcome = value["outcome"] as? JsonObject ?: return null
        val group = outcome.text("group") ?: return null
        val results = (outcome["results"] as? JsonArray)?.mapNotNull { item ->
            val row = item as? JsonObject ?: return@mapNotNull null
            val to = AssistantId.fromId(row.text("to")) ?: return@mapNotNull null
            SendMailResult(to, row.text("file"), row.text("error"))
        } ?: return null
        return RemoteSendResult.Ok(SendMailOutcome(group, results))
    }

    /** 빈 문자열도 받는다(질문의 머리말처럼 비어 있을 수 있는 값). */
    private fun JsonObject.string(key: String): String? {
        val primitive = this[key] as? JsonPrimitive ?: return null
        return if (primitive.isString) primitive.content else null
    }

    private fun JsonObject.bool(key: String): Boolean? {
        val primitive = this[key] as? JsonPrimitive ?: return null
        return if (primitive.isString) null else primitive.booleanOrNull
    }

    private fun JsonObject.text(key: String): String? {
        val element: JsonElement = this[key] ?: return null
        val primitive = element as? JsonPrimitive ?: return null
        return if (primitive.isString && primitive.content.isNotEmpty()) primitive.content else null
    }
}
