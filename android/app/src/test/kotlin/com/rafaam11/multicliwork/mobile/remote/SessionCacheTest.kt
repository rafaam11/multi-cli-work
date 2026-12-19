package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.data.KeyValueStore
import com.rafaam11.multicliwork.mobile.notify.SessionSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionCacheTest {
    private class MemoryStore : KeyValueStore {
        val values = mutableMapOf<String, String>()
        override fun get(key: String) = values[key]
        override fun put(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
    }

    private val day = 24 * 60 * 60 * 1000L
    private var now = 10 * day
    private val store = MemoryStore()
    private val cache = SessionCache(store) { now }
    private val pending = Pending(1, PendingKind.PLAN, "ExitPlanMode", null, emptyList(), "# 비밀 계획", answerable = true, truncated = false)
    private val session = SessionSummary("s1", "리팩터", "awaiting-approval", projectName = "mcw", kind = "claude",
        updatedAt = "2026-12-20T01:00:00Z", turn = TurnPreview("비밀 요청", null, "비밀 답", null), pending = pending)

    @Test
    fun keepsNamesAndStatesButNoPromptsRepliesOrPlans() {
        cache.save("h1", listOf(session))
        val loaded = cache.load().getValue("h1")
        assertEquals(now, loaded.savedAtMs)
        assertEquals(listOf(session.copy(turn = null, pending = null)), loaded.sessions)
        assertFalse(store.values.values.joinToString().contains("비밀"))
    }

    @Test
    fun dropsListsOlderThanAWeekAndRemovedPcs() {
        cache.save("old", listOf(session))
        now += 7 * day + 1
        cache.save("new", listOf(session))
        assertEquals(setOf("new"), cache.load().keys)
        cache.remove("new")
        assertTrue(cache.load().isEmpty())
    }

    @Test
    fun startsEmptyWhenTheStoreIsBroken() {
        store.values["sessions"] = "{broken"
        assertTrue(cache.load().isEmpty())
    }
}
