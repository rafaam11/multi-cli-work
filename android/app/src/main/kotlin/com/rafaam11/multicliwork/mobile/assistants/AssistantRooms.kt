package com.rafaam11.multicliwork.mobile.assistants

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import kotlin.math.ceil
import kotlin.math.max

private const val DAY_MS = 24L * 60L * 60_000L
private const val HOUR_MS = 60L * 60_000L
private const val UNREAD_LIMIT_MS = 24L * HOUR_MS
private const val STILL_LIMIT_MS = 72L * HOUR_MS
private const val NEXT_STEP_MS = 72L * HOUR_MS
const val RECENT_DAYS = 8
const val ROOM_DAYS = 30

private const val REQUEST_HEADING = "요청 사항"
private const val KNOWN_HEADING = "현재까지 확인한 내용"

enum class AttentionKind { BLOCKED, APPROVE, ANSWER, WAKE, STALE, NEXT_STEP }

data class RoomDelivery(
    val assistant: AssistantId,
    val mail: AssistantMail,
    val replies: List<AssistantMail>,
    val followedUp: Boolean,
)

sealed interface RoomEntry

data class RoomSaying(
    val group: String,
    val message: String,
    val urgent: Boolean,
    val shared: Boolean,
    val sentAt: String,
    val deliveries: List<RoomDelivery>,
) : RoomEntry

data class RoomAnswer(
    val assistant: AssistantId,
    val mail: AssistantMail,
    val saying: RoomSaying?,
) : RoomEntry

data class Room(
    val id: String,
    val title: String,
    val assistants: List<AssistantId>,
    val lastTo: List<AssistantId>,
    val entries: List<RoomEntry>,
    val asked: Int,
    val answered: Int,
    val lastAt: String,
    val lastAtExact: Boolean,
    val cut: Boolean,
)

data class SentItem(
    val assistant: AssistantId,
    val mail: AssistantMail,
    val replies: List<AssistantMail>,
)

data class SentGroup(
    val group: String,
    val title: String,
    val whenText: String,
    /** Original room id when this group is a follow-up; null when it started a new room. */
    val room: String?,
    val items: List<SentItem>,
)

data class AnswerPreview(
    val sections: List<AssistantMailSection>,
    val more: Boolean,
)

fun parseIsoEpochMs(iso: String): Long {
    runCatching { return Instant.parse(iso).toEpochMilli() }
    runCatching { return OffsetDateTime.parse(iso).toInstant().toEpochMilli() }
    runCatching { return LocalDateTime.parse(iso).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli() }
    runCatching { return LocalDate.parse(iso).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() }
    return 0L
}

fun movedAt(mail: AssistantMail): String = if (mail.updatedAt > mail.sentAt) mail.updatedAt else mail.sentAt

fun keepsArchived(file: String, days: Int, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): Boolean {
    if (file.length < 10) return false
    val day = runCatching { LocalDate.parse(file.substring(0, 10)) }.getOrNull() ?: return false
    val endOfDay = day.atTime(23, 59, 59).atZone(zone).toInstant().toEpochMilli()
    return endOfDay >= nowMs - days * DAY_MS
}

fun recentMails(mails: List<AssistantMail>, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): List<AssistantMail> =
    mails.filter { !it.archived || keepsArchived(it.file, RECENT_DAYS, nowMs, zone) }

fun receiversOf(mail: AssistantMail): List<AssistantId> {
    if (mail.to == "all") return AssistantId.entries.filter { it.id != mail.from }
    val target = AssistantId.fromId(mail.to) ?: return emptyList()
    return listOf(target)
}

fun mailsFor(mails: List<AssistantMail>, assistant: AssistantId? = null): List<AssistantMail> =
    mails.filter { assistant == null || it.from == assistant.id || assistant in receiversOf(it) }
        .sortedByDescending { movedAt(it) }

fun answersTo(mail: AssistantMail, mails: List<AssistantMail>): List<AssistantMail> {
    if (mail.from != ME || mail.taskId == null) return emptyList()
    return mails.filter { it.to == ME && it.from == mail.to && it.parentTask == mail.taskId }
        .sortedByDescending { movedAt(it) }
}

fun isFollowedUp(mail: AssistantMail, mails: List<AssistantMail>): Boolean {
    val room = roomIdOf(mail) ?: return false
    val group = groupOf(mail) ?: return false
    return mails.any { later -> later.to == mail.to && roomIdOf(later) == room && (groupOf(later) ?: "") > group }
}

fun isSharedMail(mail: AssistantMail): Boolean =
    mail.sections.any { it.heading == KNOWN_HEADING && it.body.trimStart().startsWith(SHARED_NOTE) }

private val TEMPLATE_LINE_1 = Regex("필요\\s*/\\s*불필요")
private val TEMPLATE_LINE_2 = Regex("승인이 필요한 경우 무엇을")
private val NO_NEED_RE = Regex("불필요|필요\\s*(?:없|하지 않)")
private val NEED_RE = Regex("필요|승인\\s*(?:뒤|후)|승인을?\\s*받")

fun approvalNeed(mail: AssistantMail): String {
    val section = mail.sections.firstOrNull { "승인" in it.heading }?.body ?: return "none"
    val text = section.lines()
        .filterNot { TEMPLATE_LINE_1.containsMatchIn(it) || TEMPLATE_LINE_2.containsMatchIn(it) }
        .joinToString("\n")
    val without = text.replace(NO_NEED_RE, "")
    if (!NEED_RE.containsMatchIn(without)) return "none"
    return if (without == text) "required" else "partial"
}

fun attentionKind(mail: AssistantMail, nowMs: Long): AttentionKind? {
    val since = movedAt(mail)
    val age = nowMs - parseIsoEpochMs(since)
    val state = when (mail.status) {
        AssistantMailStatus.ARCHIVED -> null
        AssistantMailStatus.BLOCKED -> AttentionKind.BLOCKED
        AssistantMailStatus.REVIEW -> AttentionKind.APPROVE
        AssistantMailStatus.COMPLETED -> if (age < NEXT_STEP_MS && approvalNeed(mail) != "none") AttentionKind.NEXT_STEP else null
        AssistantMailStatus.PENDING -> when {
            approvalNeed(mail) == "required" -> AttentionKind.APPROVE
            AssistantId.fromId(mail.to)?.opensMailbox == false -> AttentionKind.WAKE
            age > UNREAD_LIMIT_MS -> AttentionKind.STALE
            else -> null
        }
        AssistantMailStatus.IN_PROGRESS -> if (age > STILL_LIMIT_MS) AttentionKind.STALE else null
    }
    val decides = state == AttentionKind.BLOCKED || state == AttentionKind.APPROVE || state == AttentionKind.NEXT_STEP
    return if (mail.to != ME || decides) state else if (mail.archived || mail.status == AssistantMailStatus.ARCHIVED) null else AttentionKind.ANSWER
}

fun replyTarget(mail: AssistantMail): AssistantId =
    AssistantId.fromId(mail.to) ?: AssistantId.fromId(mail.from) ?: AssistantId.PICKLE

fun replyDraft(mail: AssistantMail, answer: String): String {
    val head = listOfNotNull("@${replyTarget(mail).nickname}", mail.taskId?.takeIf { it.isNotEmpty() }).joinToString(" ")
    return "$head\n$answer\n\n인계 파일: ${mail.file}"
}

private fun onePerFile(mails: List<AssistantMail>): List<AssistantMail> {
    val byFile = linkedMapOf<String, AssistantMail>()
    for (mail in mails) {
        if (mail.archived || mail.file !in byFile) byFile[mail.file] = mail
    }
    return byFile.values.toList()
}

private fun sayingsOf(sent: List<AssistantMail>, mails: List<AssistantMail>): List<RoomSaying> {
    val grouped = linkedMapOf<String, MutableList<AssistantMail>>()
    for (mail in sent) {
        val group = groupOf(mail) ?: continue
        grouped.getOrPut(group) { mutableListOf() }.add(mail)
    }
    return grouped.entries.sortedBy { it.key }.mapNotNull { (group, together) ->
        val deliveries = AssistantId.COMPOSE_ORDER.mapNotNull { assistant ->
            val mail = together.firstOrNull { it.to == assistant.id } ?: return@mapNotNull null
            RoomDelivery(assistant, mail, answersTo(mail, mails), isFollowedUp(mail, sent))
        }
        val first = deliveries.firstOrNull()?.mail ?: return@mapNotNull null
        val body = (first.sections.firstOrNull { it.heading == REQUEST_HEADING } ?: first.sections.firstOrNull())?.body ?: ""
        RoomSaying(
            group = group,
            message = body,
            urgent = deliveries.any { it.mail.priority == "high" },
            shared = deliveries.any { isSharedMail(it.mail) },
            sentAt = first.sentAt,
            deliveries = deliveries,
        )
    }
}

private data class Placed(val entry: RoomEntry, val at: String, val exact: Boolean)

private fun placeAnswer(mail: AssistantMail, sayings: List<RoomSaying>, room: String, cut: Boolean): Placed? {
    val assistant = AssistantId.fromId(mail.from) ?: return null
    if (mail.to != ME || mail.parentTask == null) return null
    val received = sayings.flatMap { saying ->
        saying.deliveries.filter { it.assistant == assistant }.map { saying to it.mail.taskId }
    }
    if (received.isEmpty()) return null
    val saying = received.firstOrNull { (_, taskId) -> taskId == mail.parentTask }?.first
    val inRoom = saying != null ||
        groupOfTask(mail.parentTask) == room ||
        sayings.any { s -> s.deliveries.any { it.mail.taskId == mail.parentTask } }
    if (!inRoom) return null
    val floor = saying?.sentAt ?: if (cut) null else received.first().first.sentAt
    val at = if (floor != null && parseIsoEpochMs(floor) > parseIsoEpochMs(mail.sentAt)) floor else mail.sentAt
    return Placed(RoomAnswer(assistant, mail, saying), at, mail.sentAtExact)
}

private fun comparePlaced(left: Placed, right: Placed): Int {
    val apart = parseIsoEpochMs(left.at).compareTo(parseIsoEpochMs(right.at))
    if (apart != 0) return apart
    val l = left.entry
    val r = right.entry
    return when {
        l is RoomSaying && r is RoomSaying -> l.group.compareTo(r.group)
        l is RoomSaying -> -1
        r is RoomSaying -> 1
        else -> (l as RoomAnswer).mail.file.compareTo((r as RoomAnswer).mail.file)
    }
}

private fun buildRoom(id: String, sent: List<AssistantMail>, mails: List<AssistantMail>): Room? {
    val sayings = sayingsOf(sent, mails)
    if (sayings.isEmpty()) return null
    val cut = sayings.first().group != id
    val placed = (sayings.map { Placed(it, it.sentAt, it.deliveries.first().mail.sentAtExact) } +
        mails.mapNotNull { placeAnswer(it, sayings, id, cut) })
        .sortedWith(::comparePlaced)
    val last = placed.last()
    val deliveries = sayings.flatMap { it.deliveries }
    val assistants = AssistantId.inOrder(deliveries.map { it.assistant })
    return Room(
        id = id,
        title = sayings.first().deliveries.first().mail.title,
        assistants = assistants,
        lastTo = sayings.last().deliveries.map { it.assistant },
        entries = placed.map { it.entry },
        asked = assistants.size,
        answered = deliveries.count { !it.followedUp && it.replies.isNotEmpty() },
        lastAt = last.at,
        lastAtExact = last.exact,
        cut = cut,
    )
}

/** Groups app-composed mails into rooms, most recently active first (1:1 with `assistant-rooms.ts`). */
fun roomsOf(mails: List<AssistantMail>): List<Room> {
    val each = onePerFile(mails)
    val sent = each.filter { AssistantId.fromId(it.to) != null }
    val byRoom = linkedMapOf<String, MutableList<AssistantMail>>()
    for (mail in sent) {
        val roomId = roomIdOf(mail) ?: continue
        byRoom.getOrPut(roomId) { mutableListOf() }.add(mail)
    }
    return byRoom.entries.mapNotNull { (id, mine) -> buildRoom(id, mine, each) }
        .sortedWith(compareByDescending<Room> { parseIsoEpochMs(it.lastAt) }.thenByDescending { it.id })
}

fun sentState(mail: AssistantMail, replies: List<AssistantMail>): String {
    if (replies.isNotEmpty()) return "답 옴"
    return if (mail.status == AssistantMailStatus.PENDING) "대기" else mail.status.label
}

private fun whenOfGroup(group: String): String {
    val month = group.substring(4, 6).toIntOrNull() ?: 0
    val day = group.substring(6, 8).toIntOrNull() ?: 0
    val hh = group.substring(9, 11)
    val mm = group.substring(11, 13)
    return "${month}월 ${day}일 $hh:$mm"
}

fun sentGroups(mails: List<AssistantMail>, limit: Int = 8): List<SentGroup> {
    val groups = linkedMapOf<String, MutableList<SentItem>>()
    for (mail in mails) {
        val group = groupOf(mail) ?: continue
        val assistant = AssistantId.fromId(mail.to) ?: continue
        groups.getOrPut(group) { mutableListOf() }.add(SentItem(assistant, mail, answersTo(mail, mails)))
    }
    return groups.entries
        .sortedByDescending { it.key }
        .take(limit)
        .map { (group, items) ->
            val first = items.first().mail
            val room = roomIdOf(first)
            SentGroup(
                group = group,
                title = first.title,
                whenText = whenOfGroup(group),
                room = if (room == group) null else room,
                items = items.sortedBy { AssistantId.COMPOSE_ORDER.indexOf(it.assistant) },
            )
        }
}

private val FORM_HEADINGS = setOf(
    "업무 목적",
    "완료 조건",
    "관련 자료 및 근거 링크",
    "사용자 승인 필요 여부",
    "결과 기록 위치",
)
private const val PREVIEW_MAX_LINES = 12
private const val PREVIEW_LINE_WIDTH = 60

fun answerPreview(sections: List<AssistantMailSection>): AnswerPreview {
    val filled = sections.filter { it.body.isNotBlank() }
    val said = filled.filter { it.heading !in FORM_HEADINGS }
    if (said.isEmpty()) return AnswerPreview(filled, more = false)

    var left = PREVIEW_MAX_LINES
    var cut = false
    val shown = mutableListOf<AssistantMailSection>()
    for (section in said) {
        val kept = mutableListOf<String>()
        for (line in section.body.trim().split('\n')) {
            if (left == 0) {
                cut = true
                break
            }
            val codePoints = line.codePointCount(0, line.length)
            val rows = max(1, ceil(codePoints.toDouble() / PREVIEW_LINE_WIDTH).toInt())
            if (rows > left) {
                val limit = left * PREVIEW_LINE_WIDTH
                val endIndex = line.offsetByCodePoints(0, minOf(limit, codePoints))
                kept += "${line.substring(0, endIndex)}…"
                left = 0
                cut = true
                break
            }
            kept += line
            left -= rows
        }
        if (kept.isNotEmpty()) shown += AssistantMailSection(section.heading, kept.joinToString("\n"))
        if (cut) break
    }
    return AnswerPreview(shown, more = cut || said.size < filled.size)
}

fun dayAndTime(iso: String, exact: Boolean, zone: ZoneId = ZoneId.systemDefault()): String {
    val dt = Instant.ofEpochMilli(parseIsoEpochMs(iso)).atZone(zone)
    val day = "${dt.monthValue}월 ${dt.dayOfMonth}일"
    if (!exact) return day
    return "$day %02d:%02d".format(dt.hour, dt.minute)
}

fun relativeTimeKo(iso: String, nowMs: Long): String {
    val diffSec = max(0L, (nowMs - parseIsoEpochMs(iso)) / 1000L)
    return when {
        diffSec < 60 -> "방금"
        diffSec < 3600 -> "${diffSec / 60}분 전"
        diffSec < 86400 -> "${diffSec / 3600}시간 전"
        else -> "${diffSec / 86400}일 전"
    }
}
