package com.rafaam11.multicliwork.mobile.assistants

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistantRoomsTest {
    private fun mail(
        file: String,
        from: String,
        to: String,
        taskId: String? = null,
        parentTask: String? = null,
        status: AssistantMailStatus = AssistantMailStatus.PENDING,
        priority: String? = "normal",
        title: String = "제목",
        sentAt: String = "2026-12-20T01:00:00Z",
        sentAtExact: Boolean = true,
        updatedAt: String = sentAt,
        archived: Boolean = false,
        sections: List<AssistantMailSection> = listOf(AssistantMailSection("요청 사항", "할 일")),
    ) = AssistantMail(file, archived, taskId, parentTask, from, to, status, priority, title, sentAt, sentAtExact, updatedAt, sections)

    @Test
    fun validatesMailGroupsAndWireSerialization() {
        assertTrue(isMailGroup("20261220-153000"))
        assertFalse(isMailGroup("20260230-153000"))
        assertFalse(isMailGroup("20261220-001"))

        val newRoomJson = SendMailInput(
            to = listOf(AssistantId.DUET),
            title = "테스트",
            message = "내용",
            urgent = false,
            shared = true, // Ignored because room == null.
        ).toJson()
        assertNull(newRoomJson["room"])
        assertNull(newRoomJson["shared"])
        assertNull(newRoomJson["group"])

        val followUpJson = SendMailInput(
            to = listOf(AssistantId.DUET, AssistantId.DOTS),
            title = "테스트",
            message = "이어 말함",
            urgent = true,
            room = "20261220-153000",
            shared = true,
        ).toJson()
        assertEquals("\"20261220-153000\"", followUpJson["room"].toString())
        assertEquals("true", followUpJson["shared"].toString())
    }

    @Test
    fun groupsRoomsTracksSharedMinutesAndPlacesDateOnlyRepliesAfterSaying() {
        val firstDuet = mail(
            file = "2026-12-20-jinmin-to-duet-plan.md",
            from = ME,
            to = "duet",
            taskId = "20261220-100000-duet",
            title = "릴리스 점검",
            sentAt = "2026-12-20T10:00:00Z",
        )
        // Date-only answer whose timestamp appears earlier than saying: must clamp to saying time.
        val duetReply = mail(
            file = "2026-12-20-duet-to-jinmin-plan.md",
            from = "duet",
            to = ME,
            taskId = "20261220-001",
            parentTask = "20261220-100000-duet",
            status = AssistantMailStatus.COMPLETED,
            title = "릴리스 점검 답",
            sentAt = "2026-12-20T00:00:00Z",
            sentAtExact = false,
            sections = listOf(
                AssistantMailSection("업무 목적", "점검"),
                AssistantMailSection("결론", "문제 없습니다."),
            ),
        )
        val followUpShared = mail(
            file = "2026-12-20-jinmin-to-dots-plan.md",
            from = ME,
            to = "dots",
            taskId = "20261220-110000-dots",
            parentTask = "20261220-100000-duet",
            priority = "high",
            title = "릴리스 점검",
            sentAt = "2026-12-20T11:00:00Z",
            sections = listOf(
                AssistantMailSection("요청 사항", "듀엣 답 보고 검토해 줘"),
                AssistantMailSection("현재까지 확인한 내용", "$SHARED_NOTE 다른 비서 답도 읽는다."),
            ),
        )

        val rooms = roomsOf(listOf(firstDuet, duetReply, followUpShared))
        assertEquals(1, rooms.size)
        val room = rooms.single()
        assertEquals("20261220-100000", room.id)
        assertEquals(listOf(AssistantId.DUET, AssistantId.DOTS), room.assistants)
        assertEquals(listOf(AssistantId.DOTS), room.lastTo)
        assertEquals(2, room.asked)
        assertEquals(1, room.answered)
        assertFalse(room.cut)
        assertEquals(3, room.entries.size)
        assertTrue(room.entries[0] is RoomSaying)
        assertTrue(room.entries[1] is RoomAnswer)
        val secondSaying = room.entries[2] as RoomSaying
        assertTrue(secondSaying.urgent)
        assertTrue(secondSaying.shared)
    }

    @Test
    fun buildsSentGroupsReplyDraftAndAnswerPreview() {
        val m = mail(
            file = "2026-12-20-jinmin-to-duet-a.md",
            from = ME,
            to = "duet",
            taskId = "20261220-153000-duet",
            title = "작업",
        )
        val groups = sentGroups(listOf(m))
        assertEquals(1, groups.size)
        assertEquals("12월 20일 15:30", groups.single().whenText)
        assertNull(groups.single().room)
        assertEquals("대기", sentState(m, emptyList()))

        assertEquals(
            "@고라파덕 20261220-153000-duet\n$WAKE_POINTER\n\n인계 파일: 2026-12-20-jinmin-to-duet-a.md",
            replyDraft(m, WAKE_POINTER),
        )

        val preview = answerPreview(
            listOf(
                AssistantMailSection("업무 목적", "양식 문단"),
                AssistantMailSection("핵심 요약", "짧은 답"),
            ),
        )
        assertEquals(1, preview.sections.size)
        assertEquals("핵심 요약", preview.sections.single().heading)
        assertTrue(preview.more)
    }
}
