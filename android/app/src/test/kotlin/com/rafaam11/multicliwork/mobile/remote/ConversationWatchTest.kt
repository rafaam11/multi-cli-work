package com.rafaam11.multicliwork.mobile.remote

import com.rafaam11.multicliwork.mobile.notify.StatusMessage
import com.rafaam11.multicliwork.mobile.notify.StatusMessages
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ConversationWatchTest {
    private val sent = mutableListOf<String>()
    private val capable = mutableSetOf("work", "home")
    private val watch = ConversationWatch({ if (it in capable) setOf(CONVERSATION_CAPABILITY) else emptySet() }) { host, message ->
        sent += listOfNotNull(host, (message["type"] as JsonPrimitive).content.removePrefix("conversation-"), (message["sessionId"] as? JsonPrimitive)?.content).joinToString(" ")
        true
    }
    private val talk = Conversation(listOf(TalkItem.Said("1", true, "안녕")), null, false)

    @Test
    fun followsTheOpenSessionOnly() {
        watch.open("work", "s1")
        watch.open("work", "s1")
        watch.open("work", "s2")
        watch.open("home", "s3")
        watch.close("work", "s2")
        watch.close("home", "s3")
        assertEquals(listOf("work subscribe s1", "work subscribe s2", "work unsubscribe", "home subscribe s3", "home unsubscribe"), sent)
    }

    @Test
    fun keepsTheTalkWhileFoldingAndTakesNoOther() {
        watch.open("work", "s1")
        watch.received("work", StatusMessage.ConversationUpdate("s1", talk))
        watch.received("work", StatusMessage.ConversationUpdate("s2", null))
        watch.close("work", "s1")
        watch.open("work", "s1")
        assertEquals(talk, watch.view.value?.conversation)
        watch.open("work", "s2")
        assertNull(watch.view.value?.conversation)
    }

    @Test
    fun subscribesAgainWhenThePcComesBackAndAsksNothingOfAnOlderPc() {
        capable.clear()
        watch.open("work", "s1")
        assertEquals(emptyList<String>(), sent)
        capable += "work"
        watch.onWelcome("home")
        watch.onWelcome("work")
        assertEquals(listOf("work subscribe s1"), sent)
    }

    @Test
    fun readsTheMessage() {
        val message = """{"type":"conversation","sessionId":"s1","conversation":{"items":[
            {"id":"1","role":"user","text":"고쳐","at":"t"},{"id":"2","role":"tools","count":31,"tools":[{"name":"Bash","target":"npm test"},{"name":"Task","target":null}],"at":"t"},
            {"id":"3","role":"assistant","text":"네","at":"t","truncated":true},{"id":"4","role":"later","at":"t"}],
            "running":{"name":"Bash","target":"npm test","at":"t"},"more":true}}"""
        assertEquals(
            StatusMessage.ConversationUpdate("s1", Conversation(
                listOf(TalkItem.Said("1", true, "고쳐"), TalkItem.Tools("2", 31, listOf(ToolUse("Bash", "npm test"), ToolUse("Task", null))), TalkItem.Said("3", false, "네", true)),
                RunningTool("Bash", "npm test", "t"), true,
            )),
            StatusMessages.parse(message),
        )
        assertEquals(StatusMessage.ConversationUpdate("s1", null), StatusMessages.parse("""{"type":"conversation","sessionId":"s1","conversation":null}"""))
    }
}
