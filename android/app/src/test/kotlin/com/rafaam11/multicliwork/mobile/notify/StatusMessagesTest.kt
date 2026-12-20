package com.rafaam11.multicliwork.mobile.notify

import com.rafaam11.multicliwork.mobile.assistants.AssistantId
import com.rafaam11.multicliwork.mobile.assistants.AssistantMailStatus
import com.rafaam11.multicliwork.mobile.assistants.MailboxState
import com.rafaam11.multicliwork.mobile.assistants.RemoteSendResult
import com.rafaam11.multicliwork.mobile.remote.Pending
import com.rafaam11.multicliwork.mobile.remote.PendingKind
import com.rafaam11.multicliwork.mobile.remote.PendingUpdate
import com.rafaam11.multicliwork.mobile.remote.Question
import com.rafaam11.multicliwork.mobile.remote.QuestionOption
import com.rafaam11.multicliwork.mobile.remote.Turn
import com.rafaam11.multicliwork.mobile.remote.TurnPreview
import com.rafaam11.multicliwork.mobile.remote.TurnText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StatusMessagesTest {
    @Test
    fun readsTheMessagesTheStatusLinkNeeds() {
        assertEquals(
            StatusMessage.Sessions(listOf(SessionSummary("s1", "리팩터", "working", projectName = "A", kind = "claude", updatedAt = "1"))),
            StatusMessages.parse(
                """{"type":"sessions","sessions":[{"id":"s1","projectId":"p","projectName":"A","kind":"claude","label":"리팩터","status":"working","updatedAt":"1"}]}""",
            ),
        )
        assertEquals(
            StatusMessage.Status("s1", "awaiting-input", "focused"),
            StatusMessages.parse("""{"type":"status","sessionId":"s1","status":"awaiting-input","presence":"focused"}"""),
        )
        assertEquals(StatusMessage.Title("s1", "새 제목"), StatusMessages.parse("""{"type":"title","sessionId":"s1","title":"새 제목"}"""))
        assertEquals(StatusMessage.Exit("s1"), StatusMessages.parse("""{"type":"exit","sessionId":"s1","exitCode":0}"""))
        assertEquals(StatusMessage.Removed("s1"), StatusMessages.parse("""{"type":"removed","sessionId":"s1"}"""))
        assertEquals(
            StatusMessage.Created(SessionSummary("s2", "새 세션", "starting")),
            StatusMessages.parse("""{"type":"created","session":{"id":"s2","label":"새 세션","status":"starting"}}"""),
        )
        assertEquals(
            StatusMessage.Welcome("회사PC", hostId = "h"),
            StatusMessages.parse("""{"type":"welcome","hostId":"h","hostName":"회사PC","deviceId":"d","protocolVersion":1,"shellLatest":null}"""),
        )
    }

    @Test
    fun treatsAMissingPresenceAsUnknown() {
        // v1.36 이하 호스트는 presence를 싣지 않는다.
        assertEquals(
            StatusMessage.Status("s1", "awaiting-approval", null),
            StatusMessages.parse("""{"type":"status","sessionId":"s1","status":"awaiting-approval"}"""),
        )
    }

    @Test fun readsOptionalContextAndSeenSyncWithoutAcceptingInvalidClocks() {
        val welcome = StatusMessages.parse("""{"type":"welcome","hostName":"PC","capabilities":["session-seen-v1"]}""") as StatusMessage.Welcome
        assertEquals(StatusMessage.Welcome("PC", capabilities = setOf("session-seen-v1")), welcome)
        assertEquals(true, welcome.seenSync)
        assertEquals(StatusMessage.Seen("s", Attention(4, 3)), StatusMessages.parse("""{"type":"seen","sessionId":"s","attention":{"generation":4,"seenThrough":3}}"""))
        assertNull(StatusMessages.parse("""{"type":"seen","sessionId":"s","attention":{"generation":1,"seenThrough":2}}"""))
        val workspace = StatusMessages.parse("""{"type":"workspace","session":{"id":"s","label":"제목","status":"working","projectName":"P","cwd":"/repo/feature","kind":"codex","worktreeBranch":"feat/x","attention":{"generation":4,"seenThrough":3}}}""") as StatusMessage.Created
        assertEquals("/repo/feature", workspace.session.cwd)
        assertEquals("feat/x", workspace.session.worktreeBranch)
        assertEquals(Attention(4, 3), workspace.session.attention)
    }

    @Test
    fun ignoresWhatItDoesNotUse() {
        assertNull(StatusMessages.parse("""{"type":"data","sessionId":"s1","data":"x","sequence":1}"""))
        assertNull(StatusMessages.parse("""{"type":"someday"}"""))
        assertNull(StatusMessages.parse("""{"type":"status","sessionId":"s1"}"""))
        assertNull(StatusMessages.parse("not json"))
        assertNull(StatusMessages.parse("[1,2]"))
    }

    private fun session(extra: String) = StatusMessages.parse(
        """{"type":"sessions","sessions":[{"id":"s1","label":"L","status":"awaiting-approval","updatedAt":"2026-12-20T01:00:00.000Z"$extra}]}""",
    ) as StatusMessage.Sessions

    @Test
    fun readsTheLastTurnAndAPermissionRequest() {
        val summary = session(
            ""","turn":{"prompt":"빌드 고쳐","promptAt":"2026-12-20T00:59:00.000Z","replyMatchesPrompt":false},""" +
                """"pending":{"id":3,"kind":"permission","tool":"Bash","summary":"npm test","answerable":true}""",
        ).sessions.single()
        assertEquals(TurnPreview("빌드 고쳐", "2026-12-20T00:59:00.000Z", null, null), summary.turn)
        assertEquals(Pending(3, PendingKind.PERMISSION, "Bash", "npm test", emptyList(), null, answerable = true, truncated = false), summary.pending)
    }

    @Test
    fun readsQuestionAndPlanRequests() {
        val question = session(
            ""","pending":{"id":4,"kind":"question","tool":"AskUserQuestion","summary":null,"answerable":true,""" +
                """"questions":[{"question":"색?","header":"","multiSelect":false,"options":[{"label":"red","description":"r"},{"label":"blue","description":""}]}]}""",
        ).sessions.single().pending!!
        assertEquals(PendingKind.QUESTION, question.kind)
        assertEquals(listOf(Question("색?", "", false, listOf(QuestionOption("red", "r"), QuestionOption("blue", "")))), question.questions)
        val plan = session(""","pending":{"id":5,"kind":"plan","tool":"ExitPlanMode","summary":null,"plan":"# 계획\n- 하나","answerable":false,"truncated":true}""")
            .sessions.single().pending!!
        assertEquals(PendingKind.PLAN, plan.kind)
        assertEquals("# 계획\n- 하나", plan.plan)
        assertEquals(true, plan.truncated)
    }

    @Test
    fun treatsAPendingWithoutKindOrIdAsAnOlderHostsPermission() {
        val pending = session(""","pending":{"tool":null,"summary":null,"answerable":false}""").sessions.single().pending!!
        assertEquals(PendingKind.PERMISSION, pending.kind)
        assertNull(pending.id)
    }

    @Test
    fun dropsABrokenPending() {
        assertNull(session(""","pending":{"id":1,"kind":"question","answerable":true,"questions":"nope"}""").sessions.single().pending)
        assertNull(session(""","pending":{"id":1,"kind":"mystery","answerable":true}""").sessions.single().pending)
        assertNull(session(""","pending":{"id":-1,"answerable":true}""").sessions.single().pending)
    }

    @Test
    fun tellsAMissingPendingFromAClearedOne() {
        val base = """{"type":"status","sessionId":"s1","status":"working""""
        assertEquals(PendingUpdate.Unchanged, (StatusMessages.parse("$base}") as StatusMessage.Status).pending)
        assertEquals(PendingUpdate.Cleared, (StatusMessages.parse("""$base,"pending":null}""") as StatusMessage.Status).pending)
        val set = (StatusMessages.parse("""$base,"pending":{"id":2,"kind":"permission","tool":"Bash","summary":"ls","answerable":true}}""") as StatusMessage.Status).pending
        assertEquals(2L, (set as PendingUpdate.Set).pending.id)
    }

    @Test
    fun readsTheRepliesToRequests() {
        assertEquals(
            StatusMessage.TurnReply("s1", Turn(TurnText("요청", "t1", false), null)),
            StatusMessages.parse("""{"type":"turn","sessionId":"s1","turn":{"prompt":{"text":"요청","at":"t1","truncated":false},"reply":null,"replyMatchesPrompt":false}}"""),
        )
        assertEquals(
            StatusMessage.Answered("r1", "s1", "stale", null),
            StatusMessages.parse("""{"type":"answered","requestId":"r1","sessionId":"s1","result":"stale"}"""),
        )
        assertEquals(
            StatusMessage.Catalog(listOf("p1" to "mcw"), listOf("claude" to "Claude Code")),
            StatusMessages.parse("""{"type":"catalog","projects":[{"id":"p1","name":"mcw"}],"agents":[{"id":"claude","label":"Claude Code"}]}"""),
        )
        assertEquals(StatusMessage.Started("s9"), StatusMessages.parse("""{"type":"started","sessionId":"s9"}"""))
        assertEquals(StatusMessage.Error("failed", "세션을 찾을 수 없습니다"), StatusMessages.parse("""{"type":"error","code":"failed","message":"세션을 찾을 수 없습니다"}"""))
        val welcome = StatusMessages.parse("""{"type":"welcome","hostId":"h","hostName":"PC","capabilities":["turns-v1","pending-v1","answer-v1"]}""") as StatusMessage.Welcome
        assertEquals(setOf("turns-v1", "pending-v1", "answer-v1"), welcome.capabilities)
    }

    @Test
    fun readsAssistantSnapshotsAndSendResults() {
        val snap = StatusMessages.parse(
            """{"type":"assistants","assistants":{"state":"ready","writable":true,"checkedAt":"2026-12-20T01:00:00Z","broken":1,"run":"r9","mails":[""" +
                """{"file":"2026-12-20-jinmin-to-duet-a.md","archived":false,"taskId":"20261220-100000-duet","parentTask":null,""" +
                """"from":"jinmin","to":"duet","status":"pending","priority":"high","title":"제목","sentAt":"2026-12-20T01:00:00Z",""" +
                """"sentAtExact":true,"updatedAt":"2026-12-20T01:05:00Z","sections":[{"heading":"요청 사항","body":"본문"}]}]}}""",
        ) as StatusMessage.Assistants
        assertEquals(MailboxState.READY, snap.snapshot.state)
        assertEquals(true, snap.snapshot.writable)
        assertEquals(1, snap.snapshot.broken)
        assertEquals("r9", snap.snapshot.run)
        assertEquals(1, snap.snapshot.mails.size)
        assertEquals(AssistantMailStatus.PENDING, snap.snapshot.mails.single().status)

        val ok = StatusMessages.parse(
            """{"type":"assistants-sent","requestId":"req1","result":{"ok":true,"outcome":{"group":"20261220-100000","results":[{"to":"duet","file":"a.md","error":null}]}}}""",
        ) as StatusMessage.AssistantsSent
        assertEquals("req1", ok.requestId)
        val outcome = (ok.result as RemoteSendResult.Ok).outcome
        assertEquals("20261220-100000", outcome.group)
        assertEquals(AssistantId.DUET, outcome.results.single().to)

        val fail = StatusMessages.parse(
            """{"type":"assistants-sent","requestId":"req2","result":{"ok":false,"message":"우편함 없음"}}""",
        ) as StatusMessage.AssistantsSent
        assertEquals(RemoteSendResult.Fail("우편함 없음"), fail.result)
    }
}
